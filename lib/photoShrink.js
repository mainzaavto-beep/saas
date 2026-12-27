// lib/photoShrink.js — клиентская утилита: картинка → уменьшенный data-URL для фото товара (справочник моделей,
// «Производственный план»). Только браузер (canvas). Лимит на сервере — PHOTO_MAX_CHARS в lib/productionPlan.js.
// Картинка → уменьшенный JPEG (длинная сторона ≤ 200 px): в БД лежит маленькая плашка, не оригинал.
export function shrink(file, maxSide = 200, quality = 0.82) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, maxSide / Math.max(img.width, img.height, 1));
      const cv = document.createElement("canvas");
      cv.width = Math.max(1, Math.round(img.width * k));
      cv.height = Math.max(1, Math.round(img.height * k));
      const ctx = cv.getContext("2d");
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, cv.width, cv.height);
      ctx.drawImage(img, 0, 0, cv.width, cv.height);
      URL.revokeObjectURL(url);
      resolve(cv.toDataURL("image/jpeg", quality));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("не удалось прочитать картинку")); };
    img.src = url;
  });
}

// Ключ, под которым лежит СВОЁ фото товара (его можно убрать); null — фото нет либо оно из каталога площадки.
