import test from "node:test";
import assert from "node:assert/strict";
import {
  gtinCheckDigitOk, normalizeGtin, isMarketGtin, parseMarkingCode, splitCodeLines,
  classifyUpload, validateIssueInput, buildMarkingRows, parseReturnCodeIds, maskCodeLine, gtinCardConflict,
} from "../marking.js";

const GS = "\x1d";
const GTIN = "04630726569336";
const SER = "AbC123dEf4567";
const K91 = "EE10";
const K92 = "dGVzdGNyeXB0b3RhaWxmb3J0ZXN0aW5nb25seTEyMzQ1Ng=="; // 44+ симв.
const T92 = K92.slice(0, 44);
const code = (ser = SER, gtin = GTIN) => `01${gtin}21${ser}${GS}91${K91}${GS}92${T92}`;

test("контрольная цифра GTIN (GS1 mod-10)", () => {
  assert.equal(gtinCheckDigitOk("04630726569336"), true);
  assert.equal(gtinCheckDigitOk("04630726569337"), false);
  assert.equal(gtinCheckDigitOk("4630726569336"), true);
});

test("normalizeGtin: 13 → 14 с ведущим 0, мусор → null", () => {
  assert.equal(normalizeGtin("4630726569336"), "04630726569336");
  assert.equal(normalizeGtin(" 04630726569336 "), "04630726569336");
  assert.equal(normalizeGtin("123"), null);
  assert.equal(normalizeGtin("04630726569337"), null);
  assert.equal(normalizeGtin(null), null);
});

test("isMarketGtin: внутренний ШК WB 20… отсекается", () => {
  assert.equal(isMarketGtin("2062858278022"), null);
  assert.equal(isMarketGtin("04630726569336"), "04630726569336");
  assert.equal(isMarketGtin("4630726569336"), "04630726569336");
  assert.equal(isMarketGtin("abc"), null);
});

test("parseMarkingCode: все формы разделителя дают один ключ и один full", () => {
  const forms = [
    code(),
    `01${GTIN}21${SER}\\u001d91${K91}\\u001d92${T92}`,
    `01${GTIN}21${SER}<GS>91${K91}<GS>92${T92}`,
    `01${GTIN}21${SER}\\x1d91${K91}\\x1d92${T92}`,
    `01${GTIN}21${SER}91${K91}92${T92}`,
    `(01)${GTIN}(21)${SER}(91)${K91}(92)${T92}`,
  ];
  for (const f of forms) {
    const r = parseMarkingCode(f);
    assert.ok(r, `не разобрано: ${JSON.stringify(f)}`);
    assert.equal(r.gtin, GTIN);
    assert.equal(r.serial, SER);
    assert.equal(r.full, code());
  }
});

test("parseMarkingCode: короткая форма 01+21 без хвоста распознаётся, но помечена tail:false", () => {
  const r = parseMarkingCode(`01${GTIN}21${SER}`);
  assert.deepEqual(r, { gtin: GTIN, serial: SER, full: `01${GTIN}21${SER}`, tail: false });
  assert.equal(parseMarkingCode(code()).tail, true);
});

test("parseMarkingCode: криптохвост строгий — 91 = 4 символа, 92 = 44 символа base64", () => {
  assert.equal(parseMarkingCode(code() + ";04601234567893;Model"), null);
  assert.equal(parseMarkingCode(`01${GTIN}21${SER}${GS}91${K91}${GS}92${T92.slice(0, 43)}`), null);
  assert.equal(parseMarkingCode(`01${GTIN}21${SER}${GS}91E;10${GS}92${T92}`), null);
});

test("parseMarkingCode: серийный только из набора GS1 (без ^, кириллицы, управляющих)", () => {
  assert.equal(parseMarkingCode(code("AbC123dEf456^")), null);
  assert.equal(parseMarkingCode(code("AbC123dEf456Ж")), null);
  assert.ok(parseMarkingCode(code(`A(1)%&*+,-./:`)));
});

test("splitCodeLines: CSV без кавычек с лишними колонками → чистый код", () => {
  assert.deepEqual(splitCodeLines(`${code()};04601234567893;Model\n`), [code()]);
});

test("classifyUpload: код без криптохвоста отклоняется с причиной no_tail", () => {
  const r = classifyUpload([`01${GTIN}21${SER}`, code("A000000000001")], { gtin: GTIN });
  assert.equal(r.counts.no_tail, 1);
  assert.equal(r.counts.accepted, 1);
  assert.deepEqual(r.rejected.map((x) => x.reason), ["no_tail"]);
});

test("parseReturnCodeIds: не передано — вся выдача; не массив/пусто — ошибка", () => {
  assert.deepEqual(parseReturnCodeIds(undefined), { ids: null });
  assert.deepEqual(parseReturnCodeIds(null), { ids: null });
  assert.ok(parseReturnCodeIds("5").error);
  assert.ok(parseReturnCodeIds([]).error);
  assert.ok(parseReturnCodeIds([0, -1, "x"]).error);
  assert.deepEqual(parseReturnCodeIds([1, "2", 2]), { ids: [1, 2] });
});

test("maskCodeLine: без криптохвоста, коротко", () => {
  assert.equal(maskCodeLine(code()), `01${GTIN}21${SER}`);
  assert.ok(!maskCodeLine(code()).includes(T92));
  assert.equal(maskCodeLine("мусор"), "мусор");
});

test("parseMarkingCode: мусор и битая контрольная → null", () => {
  assert.equal(parseMarkingCode("hello"), null);
  assert.equal(parseMarkingCode(""), null);
  assert.equal(parseMarkingCode(code(SER, "04630726569337")), null);
  // 91 есть, 92 нет
  assert.equal(parseMarkingCode(`01${GTIN}21${SER}${GS}91${K91}`), null);
});

test("splitCodeLines: BOM, CRLF, пустые строки, CSV в кавычках", () => {
  const out = splitCodeLines(`﻿${code("A000000000001")}\r\n\r\n   \r\n"${code("A000000000002")}";x;y\r\n`);
  assert.equal(out.length, 2);
  assert.equal(out[0], code("A000000000001"));
  assert.equal(out[1], code("A000000000002"));
});

test("splitCodeLines: CSV — код не в первой колонке, разделитель запятая", () => {
  const out = splitCodeLines(`№,Код\n1,"${code("A000000000003")}"\n`);
  assert.deepEqual(out, [code("A000000000003")]);
});

test("classifyUpload: итоги по причинам", () => {
  const OTHER = "04630726569343"; // другой валидный GTIN
  assert.equal(gtinCheckDigitOk(OTHER), true);
  const lines = [
    code("A000000000001"),
    code("A000000000002"),
    code("A000000000001"),           // повтор внутри файла
    code("A000000000009"),           // уже в базе
    code("A000000000005", OTHER),    // чужой GTIN
    "мусор",
  ];
  const r = classifyUpload(lines, { gtin: GTIN, existing: new Set([`${GTIN}|A000000000009`]) });
  assert.deepEqual(r.counts, { total: 6, accepted: 2, dup_in_file: 1, dup_in_db: 1, wrong_gtin: 1, bad_format: 1, no_tail: 0 });
  assert.deepEqual(r.accepted.map((c) => c.serial), ["A000000000001", "A000000000002"]);
  assert.deepEqual(r.rejected.map((x) => x.reason).sort(), ["bad_format", "dup_in_db", "dup_in_file", "wrong_gtin"]);
});

test("validateIssueInput: количество и получатель", () => {
  for (const qty of [0, -5, 2.5, "abc", 100001, "", null]) {
    assert.ok(validateIssueInput({ qty, recipient_text: "Фабрика" }).error, `qty=${qty}`);
  }
  assert.ok(validateIssueInput({ qty: 5 }).error, "без получателя");
  const ok = validateIssueInput({ qty: "300", recipient_text: " Фабрика ", note: "" });
  assert.equal(ok.qty, 300);
  assert.equal(ok.recipient_text, "Фабрика");
  assert.equal(ok.recipient_supplier, null);
  assert.equal(validateIssueInput({ qty: 1, recipient_supplier: "7" }).recipient_supplier, 7);
});

test("buildMarkingRows: два GTIN на размер, красная подсветка, модель без GTIN", () => {
  const directory = [
    { id: 1, code: "BK10", name: "Сердце", photo: "p1" },
    { id: 2, code: "BK2", name: "Гладкий", photo: null },
    { id: 3, code: "BK3", name: "Лишний", photo: null },
  ];
  const gtins = [
    { id: 11, gtin: "04630726569336", article_id: 1, size: "M" },
    { id: 12, gtin: "04630726569343", article_id: 1, size: " m " },
    { id: 13, gtin: "04630726569350", article_id: 1, size: "S" },
  ];
  const counts = new Map([[11, { free: 10, issued: 3, spoiled: 1 }], [12, { free: 5, issued: 0, spoiled: 0 }]]);
  const need = new Map([
    [1, new Map([["m", { ff: 4, ordered: 7, plan: 20 }], ["xl", { ff: null, ordered: 2, plan: 0 }]])],
    [2, new Map([["s", { ff: null, ordered: 0, plan: 5 }]])],
  ]);
  const rows = buildMarkingRows({ directory, gtins, counts, need });
  // порядок: BK2 раньше BK10 (numeric)
  assert.deepEqual(rows.map((r) => `${r.code}/${r.size}`), ["BK2/S", "BK10/S", "BK10/M", "BK10/XL"]);
  const m = rows.find((r) => r.code === "BK10" && r.size === "M");
  assert.equal(m.free, 15);
  assert.equal(m.short, true);
  assert.equal(m.gtins.length, 2);
  assert.deepEqual(m.gtins[0], { id: 11, gtin: "04630726569336", free: 10, issued: 3, spoiled: 1 });
  assert.equal(m.ff, 4);
  assert.equal(m.ordered, 7);
  const s = rows.find((r) => r.code === "BK10" && r.size === "S");
  assert.equal(s.free, 0);
  assert.equal(s.short, false);
  assert.equal(s.plan, 0);
  const bk2 = rows.find((r) => r.code === "BK2");
  assert.deepEqual(bk2.gtins, []);
  assert.equal(bk2.short, true);
  assert.equal(rows.some((r) => r.code === "BK3"), false);
});

test("gtinCardConflict: размер и модель сверяются с карточками WB/Ozon, где есть этот GTIN", () => {
  const cards = [
    { source: "wb", nm_id: 831685664, product_id: null, size: "L", articleIds: [] },
    { source: "ozon", nm_id: null, product_id: 555, size: " l ", articleIds: [16] },
  ];
  // карточек нет — проверять не с чем
  assert.equal(gtinCardConflict({ size: "M", articleId: 16 }, []), null);
  // размер совпал (без регистра/пробелов), модель совпала
  assert.equal(gtinCardConflict({ size: "l", articleId: 16 }, cards), null);
  // размер не совпал ни с одной карточкой
  const e1 = gtinCardConflict({ size: "M", articleId: 16 }, cards);
  assert.match(e1, /WB 831685664/);
  assert.match(e1, /размер L/);
  // карточка привязана к другой модели
  const e2 = gtinCardConflict({ size: "L", articleId: 99 }, cards, new Map([[16, "BK001"]]));
  assert.match(e2, /BK001/);
  // у карточки нет размера — размер не сверяем; модель не привязана — модель не сверяем
  assert.equal(gtinCardConflict({ size: "XL", articleId: 7 }, [{ source: "wb", nm_id: 1, size: "", articleIds: [] }]), null);
  // хватает совпадения с одной из карточек
  assert.equal(gtinCardConflict({ size: "46", articleId: 16 },
    [{ source: "wb", nm_id: 1, size: "M", articleIds: [] }, { source: "ozon", product_id: 2, size: "46", articleIds: [] }]), null);
});
