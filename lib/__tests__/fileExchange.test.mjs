import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, symlinkSync, mkdirSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { safeFileName, uniqueName, resolveInDir, listFiles, saveFile, removeFile, isOpsUser } from "../fileExchange.js";

test("safeFileName: только имя файла, без путей, управляющих символов и точек в начале", () => {
  assert.equal(safeFileName("отчёт 2026.xlsx"), "отчёт 2026.xlsx");
  assert.equal(safeFileName("../../etc/passwd"), "passwd");
  assert.equal(safeFileName("C:\\Users\\a\\файл.pdf"), "файл.pdf");
  assert.equal(safeFileName(".env.local"), "env.local");
  assert.equal(safeFileName("a\u0000b\nc.txt"), "abc.txt");
  assert.equal(safeFileName("   "), null);
  assert.equal(safeFileName(".."), null);
  assert.equal(safeFileName(null), null);
  assert.ok(safeFileName("я".repeat(300) + ".pdf").length <= 150);
  assert.ok(safeFileName("я".repeat(300) + ".pdf").endsWith(".pdf"));
});

test("uniqueName: занятое имя получает номер перед расширением", () => {
  assert.equal(uniqueName("a.pdf", new Set()), "a.pdf");
  assert.equal(uniqueName("a.pdf", new Set(["a.pdf"])), "a (2).pdf");
  assert.equal(uniqueName("a.pdf", new Set(["a.pdf", "a (2).pdf"])), "a (3).pdf");
  assert.equal(uniqueName("README", new Set(["README"])), "README (2)");
});

test("resolveInDir: только существующий обычный файл прямо в папке", () => {
  const dir = mkdtempSync(join(tmpdir(), "fx-"));
  writeFileSync(join(dir, "ok.txt"), "1");
  writeFileSync(join(dir, ".hidden"), "1");
  mkdirSync(join(dir, "sub"));
  writeFileSync(join(dir, "..secret"), "1");
  symlinkSync("/etc/hostname", join(dir, "link.txt"));
  assert.equal(resolveInDir(dir, "ok.txt"), join(dir, "ok.txt"));
  for (const bad of ["../ok.txt", "sub", "link.txt", ".hidden", "нет.txt", "", "sub/../ok.txt", "/etc/hostname"]) {
    assert.equal(resolveInDir(dir, bad), null, bad);
  }
});

test("listFiles / saveFile / removeFile", () => {
  const dir = mkdtempSync(join(tmpdir(), "fx-"));
  writeFileSync(join(dir, ".hidden"), "x");
  symlinkSync("/etc/hostname", join(dir, "link.txt"));
  mkdirSync(join(dir, "sub"));
  const a = saveFile(dir, "../отчёт.xlsx", Buffer.from("abc"));
  assert.equal(a, "отчёт.xlsx");
  assert.equal(saveFile(dir, "отчёт.xlsx", Buffer.from("de")), "отчёт (2).xlsx");
  assert.equal(readFileSync(join(dir, "отчёт.xlsx"), "utf8"), "abc");
  assert.equal(saveFile(dir, "..", Buffer.from("x")), null);
  const list = listFiles(dir);
  assert.deepEqual(list.map((f) => f.name).sort(), ["отчёт (2).xlsx", "отчёт.xlsx"]);
  assert.equal(list.find((f) => f.name === "отчёт.xlsx").size, 3);
  assert.ok(list[0].mtime);
  assert.equal(removeFile(dir, "отчёт.xlsx"), true);
  assert.equal(existsSync(join(dir, "отчёт.xlsx")), false);
  assert.equal(removeFile(dir, "link.txt"), false);
  assert.equal(existsSync("/etc/hostname"), true);
});

test("isOpsUser: только перечисленные id", () => {
  assert.equal(isOpsUser(1, "1, 5"), true);
  assert.equal(isOpsUser("5", "1,5"), true);
  assert.equal(isOpsUser(2, "1,5"), false);
  assert.equal(isOpsUser(1, ""), false);
  assert.equal(isOpsUser(null, "1"), false);
});
