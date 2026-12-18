"""Клиент витрины WB для карты доставки: обещанный срок по коду точки доставки `dest`.

Прямые запросы с IP сервера к card.wb.ru / u-card антибот режет (403), ручной fetch из страницы —
тоже. Проходит только собственный запрос страницы товара: подменяем в нём `dest` и `nm` через
`page.route` + `route.continue_(url=...)` (проба 17.12.2026, спека
docs/superpowers/specs/2026-12-17-wb-delivery-map-design.md).

Правила: временный контекст Chromium (`launch` + `new_context`, НЕ профиль владельца Ozon),
`headless=False` на `DISPLAY=:99`, без HTTP(S)_PROXY; не чаще одной загрузки страницы в PAUSE_S секунд.
Только чтение публичной витрины.
"""
import re
import time
from urllib.parse import unquote

CARD_GLOB = "**/__internal/u-card/cards/v4/detail*"
BATCH = 16          # пакет nm=a;b;c — проверено на 16 (scripts/wb-delivery-find-dest.py)
PAUSE_S = 3.0
TIMEOUT_S = 60
WARMUP_ATTEMPTS = 3
FETCH_ATTEMPTS = 2  # загрузка страницы точки: повтор один раз (таймаут goto 18.12 на живом прогоне)


class WbSiteBlocked(Exception):
    """Витрина не отдала карточку (антибот / не 200)."""


def _product_url(nm):
    return f"https://www.wildberries.ru/catalog/{nm}/detail.aspx"


class WbSiteClient:
    def __init__(self, seed_nm, pause_s=PAUSE_S, timeout_s=TIMEOUT_S):
        self.seed = int(seed_nm)
        self.pause_s = pause_s
        self.timeout_s = timeout_s
        self._seed_re = re.compile(rf"[?&]nm={self.seed}(?:&|$)")
        self._sub = None            # (dest, "a;b;c") — подмена для следующей загрузки
        self._last_load = 0.0
        self._responses = []        # (status, url) ответов карточки после подмены
        self._pw = self._browser = self.page = None

    # ── жизненный цикл ──
    def __enter__(self):
        from playwright.sync_api import sync_playwright
        self._pw = sync_playwright().start()
        try:
            self._browser = self._pw.chromium.launch(headless=False)
            ctx = self._browser.new_context(locale="ru-RU")
            self.page = ctx.new_page()
            self.page.route(CARD_GLOB, self._handle)
            self.page.on("response", self._on_response)
            self._warmup()
        except BaseException:
            self.__exit__(None, None, None)
            raise
        return self

    def __exit__(self, *exc):
        try:
            if self._browser:
                self._browser.close()
        finally:
            if self._pw:
                self._pw.stop()
        return False

    # ── перехват ──
    def _handle(self, route, request):
        url = request.url
        if self._sub and self._seed_re.search(url):
            dest, nms = self._sub
            url = re.sub(r"dest=-?\d+", f"dest={dest}", url)
            url = re.sub(r"nm=[\d;]+", f"nm={nms}", url)
        route.continue_(url=url)

    def _on_response(self, resp):
        if "u-card/cards/v4/detail" in resp.url:
            self._responses.append((resp.status, resp))

    def _load(self, match):
        """Загрузить страницу seed и дождаться ответа карточки, для которого match(url) истинно.
        Возвращает (status, response|None, error) — последний подходящий; 200 имеет приоритет.
        Ошибка навигации (таймаут goto) не бросается: ответ карточки мог уже прийти, иначе
        status None и текст ошибки — решает вызывающий."""
        wait = self.pause_s - (time.monotonic() - self._last_load)
        if wait > 0:
            time.sleep(wait)
        self._responses = []
        self._last_load = time.monotonic()
        error = None
        try:
            self.page.goto(_product_url(self.seed), wait_until="domcontentloaded", timeout=self.timeout_s * 1000)
        except Exception as e:  # noqa: BLE001 — playwright Error/TimeoutError: решает вызывающий
            error = str(e).splitlines()[0][:200]
            print(f"загрузка страницы {self.seed}: {error}", flush=True)
        deadline = time.monotonic() + self.timeout_s
        seen = None
        while time.monotonic() < deadline:
            for status, resp in self._responses:
                if match(resp.url):
                    if status == 200:
                        return 200, resp, None
                    seen = (status, resp)
            self.page.wait_for_timeout(500)
        return (seen[0], seen[1], error) if seen else (None, None, error)

    def _warmup(self):
        """Антибот: первый ответ карточки 498 → страница получает токен → 200."""
        last = None
        for _ in range(WARMUP_ATTEMPTS):
            status, _resp, err = self._load(lambda u: bool(self._seed_re.search(u)))
            if status == 200:
                return
            last = err or status
        raise WbSiteBlocked(f"прогрев: карточка {self.seed} не отдана (последний статус {last})")

    # ── API ──
    def fetch_cards(self, dest, nm_ids):
        nms = ";".join(str(int(n)) for n in nm_ids)
        self._sub = (int(dest), nms)
        last = None
        try:
            for _ in range(FETCH_ATTEMPTS):
                status, resp, err = self._load(lambda u: f"dest={int(dest)}" in u and f"nm={nms}" in unquote(u))
                if status == 200:
                    return resp.json()
                last = err or f"статус {status}"
        finally:
            self._sub = None
        raise WbSiteBlocked(f"dest={dest}: {last}")
