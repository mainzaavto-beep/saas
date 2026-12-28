"use client";
// «Прогноз прибыли» — блок Главной (25.12.2026; переключатель «Сегодня / Вчера» — 26.12.2026). Данные: /api/cabinets/[id]/day-forecast,
// метод — lib/dayForecast.js. Заказы и реклама WB и Ozon обновляются каждые 30 мин (saas-orders30m).
import { useEffect, useState } from "react";
import { C, soft } from "@/lib/palette.js";

const rub = (v) => (v == null ? "—" : `${Math.round(v).toLocaleString("ru-RU")} ₽`);
const signed = (v) => (v == null ? "—" : `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(Math.round(v)).toLocaleString("ru-RU")} ₽`);
const pct = (v) => (v == null ? "—" : `${Math.round(v * 100)}%`);
const mpct = (v) => (v == null ? "—" : `${v < 0 ? "−" : ""}${Math.abs(v).toLocaleString("ru-RU", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`);
const PL = { wb: "WB", ozon: "Ozon" };
const LEVEL = { size: "по размеру", sku: "по товару", model: "по карточке", cat: "по категории", cab: "по кабинету" };
const hhmm = (dt) => {
  if (!dt) return "—";
  const d = new Date(/[zZ]$|[+-]\d\d:\d\d$/.test(dt) ? dt : dt + "+03:00");
  return d.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Moscow" });
};

export default function DayForecast({ cabinetId }) {
  const [day, setDay] = useState("today"); // today | yesterday
  const [byDay, setByDay] = useState({}); // ответ на каждый день — чтобы переключение не мигало
  const [err, setErr] = useState(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let alive = true;
    setErr(null);
    const load = () => fetch(`/api/cabinets/${cabinetId}/day-forecast?day=${day}`)
      .then((r) => r.json())
      .then((d) => { if (!alive) return; if (d.error) setErr(d.error); else { setByDay((m) => ({ ...m, [day]: d })); setErr(null); } })
      .catch((e) => { if (alive) setErr(String(e)); });
    load();
    const t = setInterval(load, 5 * 60 * 1000);
    return () => { alive = false; clearInterval(t); };
  }, [cabinetId, day]);

  const box = { background: C.surface, border: `1px solid ${C.line}`, borderRadius: 14, padding: "16px 18px", marginBottom: 16 };
  const data = byDay[day];
  const isY = day === "yesterday";
  const head = (
    <>
      <span style={{ fontSize: 15, fontWeight: 700 }}>Прогноз прибыли</span>
      <span style={{ display: "inline-flex", border: `1px solid ${C.line}`, borderRadius: 8, overflow: "hidden" }}>
        {[["today", "Сегодня"], ["yesterday", "Вчера"]].map(([k, label]) => (
          <button key={k} onClick={() => setDay(k)} aria-pressed={day === k} style={{
            border: "none", padding: "4px 10px", fontSize: 12, cursor: "pointer", fontFamily: "inherit",
            background: day === k ? soft("accent", 18) : "transparent",
            color: day === k ? C.ink : C.muted, fontWeight: day === k ? 700 : 400,
          }}>{label}</button>
        ))}
      </span>
    </>
  );
  const headRow = { display: "flex", alignItems: "baseline", gap: 10, flexWrap: "wrap" };
  if (err || !data) return (
    <div style={box}>
      <div style={headRow}>
        {head}
        <span style={{ color: err ? C.neg : C.muted, fontSize: 13 }}>{err || "считаю…"}</span>
      </div>
    </div>
  );

  const pls = Object.entries(data.platforms || {});
  const T = data.total || {};
  if (!pls.length) return null;
  const lo = T.profit - T.sd, hi = T.profit + T.sd;

  return (
    <div style={box}>
      <div style={headRow}>
        {head}
        <span style={{ fontSize: 12, color: C.faint }}>
          {isY && data.day ? `${data.day.slice(8, 10)}.${data.day.slice(5, 7)} · ` : ""}расчёт {hhmm(data.generatedAt)}
        </span>
        <button onClick={() => setOpen(!open)} style={{
          marginLeft: "auto", border: `1px solid ${C.line}`, background: "transparent", color: C.muted,
          borderRadius: 8, padding: "4px 10px", fontSize: 12, cursor: "pointer", fontFamily: "inherit",
        }}>{open ? "Скрыть заказы" : "По заказам ▸"}</button>
      </div>

      <div style={{ display: "flex", gap: 28, alignItems: "flex-end", flexWrap: "wrap", marginTop: 10 }}>
        <div title="Ожидаемая прибыль: каждый заказ × вероятность выкупа, минус налог и реклама дня. Диапазон — обычный разброс от того, какие заказы выкупят.">
          <div style={{ fontSize: 30, fontWeight: 800, color: T.profit >= 0 ? C.pos : C.neg }}>≈ {signed(T.profit)}</div>
          <div style={{ fontSize: 12, color: C.muted }}>обычно от {signed(lo)} до {signed(hi)}</div>
        </div>
        <div title="Ожидаемая прибыль ÷ ожидаемая выручка с выкупленных заказов — та же маржа, что на Главной. Не от суммы заказов: часть из них не выкупят.">
          <div style={{ fontSize: 30, fontWeight: 800, color: T.margin == null ? C.muted : T.margin >= 0 ? C.pos : C.neg }}>{mpct(T.margin)}</div>
          <div style={{ fontSize: 12, color: C.muted }}>маржа · от выручки {rub(T.revenue)}</div>
        </div>
        <div title="Сумма заказов дня по цене со скидкой продавца, без отменённых — как «Заказы, ₽» ниже на Главной.">
          <div style={{ fontSize: 30, fontWeight: 800, color: C.ink }}>{rub(T.ordersRub)}</div>
          <div style={{ fontSize: 12, color: C.muted }}>сумма заказов · {T.orders - T.cancelled} шт{T.cancelled ? ` · отменено ${T.cancelled} на ${rub(T.cancelledRub)}` : ""}</div>
        </div>
        {pls.map(([pl, f]) => (
          <div key={pl} style={{ fontSize: 13, color: C.muted, lineHeight: 1.55 }}>
            <div style={{ fontWeight: 700, color: C.ink }}>{PL[pl]}: {signed(f.profit)} · маржа {mpct(f.margin)}</div>
            <div>заказы: {f.orders - f.cancelled} шт на <b style={{ color: C.ink }}>{rub(f.ordersRub)}</b>{f.cancelled ? ` (отменено ${f.cancelled})` : ""}, последний в {hhmm(f.lastOrderAt)}</div>
            <div>прибыль заказов {signed(f.raw)} · налог −{rub(f.tax)} · реклама −{rub(f.ads)}</div>
            <Calib c={f.calibration} />
          </div>
        ))}
      </div>

      {open && pls.map(([pl, f]) => <Orders key={pl} pl={pl} f={f} />)}

      <div style={{ fontSize: 11, color: C.faint, marginTop: 10, lineHeight: 1.5 }}>
        Как считается: для каждого заказа — вероятность выкупа (по размеру, иначе по товару, карточке, категории) ×
        прибыль при выкупе + вероятность невыкупа × его убыток; доли выплаты, логистика и невыкупы — из того, чем
        закончились заказы этого товара за прошлые 2 месяца. Реклама — фактический расход за {isY ? "вчера" : "сегодня"}. Расходы кабинета (хранение, приёмка, штрафы) не входят. Это ожидание: факт дня обычно
        отличается на ±20–30 % — от того, какие именно заказы выкупят.
      </div>
    </div>
  );
}

function Calib({ c }) {
  if (!c) return null;
  if (c.bias == null) return <div style={{ fontSize: 11, color: C.faint }}>самопроверка копится: {c.days} из {c.need} дней (с 25.12, через 3 недели)</div>;
  const off = Math.abs(c.bias) >= 0.15;
  return (
    <div style={{ fontSize: 11, color: off ? C.warn : C.faint }}>
      {off ? "⚠ " : ""}за {c.days} дн. прогноз {c.bias > 0 ? "завышал" : "занижал"} на {Math.abs(Math.round(c.bias * 100))}%
    </div>
  );
}

function Orders({ pl, f }) {
  const th = { textAlign: "left", padding: "6px 8px", fontSize: 11, color: C.muted, fontWeight: 600, borderBottom: `1px solid ${C.line}` };
  const td = { padding: "5px 8px", fontSize: 12, borderBottom: `1px solid ${soft("line", 50)}` };
  const R = { ...td, textAlign: "right", fontVariantNumeric: "tabular-nums" };
  return (
    <div style={{ marginTop: 14, overflowX: "auto" }}>
      <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 4 }}>{PL[pl]}</div>
      <table style={{ width: "100%", borderCollapse: "collapse" }}>
        <thead><tr>
          <th style={th}>Время</th><th style={th}>Товар</th><th style={th}>Размер</th>
          <th style={{ ...th, textAlign: "right" }}>Цена</th><th style={{ ...th, textAlign: "right" }}>Выкуп</th>
          <th style={{ ...th, textAlign: "right" }}>Если выкупят</th><th style={{ ...th, textAlign: "right" }}>Если нет</th>
          <th style={{ ...th, textAlign: "right" }}>Ожидаемо</th>
        </tr></thead>
        <tbody>
          {f.items.map((o) => {
            const x = o.forecast;
            return (
              <tr key={o.key + o.sku} style={{ opacity: o.cancelled ? 0.5 : 1 }}>
                <td style={td}>{hhmm(o.dt)}</td>
                <td style={td}>
                  {o.name}
                  {o.cancelled && <span style={{ color: C.muted }}> · отменён</span>}
                  {x?.noCost && !o.cancelled && <span style={{ color: C.warn }} title="Себестоимость не задана — прибыль завышена"> · нет себестоимости</span>}
                </td>
                <td style={td}>{o.size || "—"}</td>
                <td style={R}>{rub(o.price)}</td>
                <td style={R} title={x?.level ? `выкуп ${LEVEL[x.level.buyout]}, деньги ${LEVEL[x.level.money]}` : ""}>
                  {x && !x.cancelled ? pct(x.p) : "—"}
                </td>
                <td style={R}>{x && !x.cancelled ? signed(x.ifSold) : "—"}</td>
                <td style={R}>{x && !x.cancelled ? signed(x.ifUnsold) : "—"}</td>
                <td style={{ ...R, fontWeight: 700, color: !x ? C.muted : x.expected >= 0 ? C.pos : C.neg }}>
                  {x ? signed(x.expected) : "нет истории"}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
