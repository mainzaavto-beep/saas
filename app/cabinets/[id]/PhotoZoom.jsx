"use client";
// Просмотр фото по клику (21.12.2026): справочник артикулов и позиции заказа закупки. Сначала показывается то, что
// уже есть на странице (плашка), затем подменяется крупным: у модели справочника — photo_full (GET
// supplier-articles?photo=<id>, миграция 095), у карточки WB — картинка «big» вместо превью c246x328.
// Закрывается кликом в любое место, Esc или ✕.
import { useEffect, useRef, useState } from "react";

// Превью WB (…/images/c246x328/1.webp) → полный размер (…/images/big/1.webp). Прочие ссылки — как есть.
export function bigPhotoUrl(url) {
  if (!url || url.startsWith("data:")) return url || null;
  return url.replace(/\/images\/c\d+x\d+\//, "/images/big/");
}

// Загрузчик крупного фото модели справочника.
export const modelFullPhoto = (cabinetId, id) => async () => {
  const r = await fetch(`/api/cabinets/${cabinetId}/supplier-articles?photo=${id}`);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j.photo || null;
};

// src — что показать сразу; full — строка или async-функция, отдающая крупное фото.
export default function PhotoZoom({ src, full, caption, onClose }) {
  const [shown, setShown] = useState(src || null);
  const [loading, setLoading] = useState(!!full);
  // Крупное грузится один раз при открытии: родитель может перерисоваться с новыми функциями full/onClose.
  const ref = useRef({ full, onClose });
  ref.current.onClose = onClose;
  useEffect(() => {
    let live = true;
    const f = ref.current.full;
    const done = (u) => { if (live) { if (u) setShown(u); setLoading(false); } };
    if (typeof f === "function") f().then(done).catch((e) => { console.error("photo zoom", e); done(null); });
    else if (f) done(f);
    const onKey = (e) => { if (e.key === "Escape") ref.current.onClose(); };
    window.addEventListener("keydown", onKey);
    return () => { live = false; window.removeEventListener("keydown", onKey); };
  }, []);
  return (
    <div onClick={onClose} style={{ position: "fixed", inset: 0, zIndex: 1000, background: "rgba(0,0,0,.82)", display: "flex",
      flexDirection: "column", alignItems: "center", justifyContent: "center", cursor: "zoom-out", padding: 20 }}>
      <span style={{ position: "absolute", top: 12, right: 18, color: "#fff", fontSize: 26, cursor: "pointer" }} title="Закрыть (Esc)">✕</span>
      {shown && <img src={shown} alt="" style={{ maxWidth: "92vw", maxHeight: "84vh", minWidth: "min(420px, 92vw)", objectFit: "contain",
        borderRadius: 8, background: "#fff", imageRendering: "auto" }} />}
      <div style={{ color: "#eee", fontSize: 14, marginTop: 10, textAlign: "center" }}>
        {caption}{loading && <span style={{ color: "#aaa" }}> · загружаю крупное…</span>}
      </div>
    </div>
  );
}

// Миниатюра, открывающая просмотр по клику.
export function ZoomThumb({ src, full, caption, size = 28, style }) {
  const [open, setOpen] = useState(false);
  if (!src) return null;
  return (
    <>
      <img src={src} alt="" title="Нажмите, чтобы увеличить" onClick={(e) => { e.stopPropagation(); setOpen(true); }}
        style={{ width: size, height: size, objectFit: "cover", borderRadius: 4, cursor: "zoom-in", ...style }} />
      {open && <PhotoZoom src={src} full={full} caption={caption} onClose={() => setOpen(false)} />}
    </>
  );
}
