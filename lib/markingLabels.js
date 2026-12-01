// Размеры этикеток «Честного знака», мм. Отдельный файл — его читает и страница (без node:fs/bwip-js в клиенте).
export const LABEL_SIZES = { "58x40": [58, 40], "43x25": [43, 25], "30x20": [30, 20] };
export const LABEL_DEFAULT = "58x40";
// PDF этикеток режется на части: генерация синхронная, 2000 этикеток ≈ 25 с CPU.
export const PDF_PART_SIZE = 2000;
export const pdfParts = (n) => Math.ceil((Number(n) || 0) / PDF_PART_SIZE);
