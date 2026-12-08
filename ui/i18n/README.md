# Çeviriler (İngilizce)

Kaynak dil Türkçedir. `ui/i18n.js`, sayfaya eklenen her metin düğümünü ve `title`, `placeholder`,
`aria-label`, `alt`, `data-tip` özniteliklerini İngilizce sözlükten çevirir. Sözlük, kaynak
dosyalara göre `parts/` altında parçalara bölünmüştür; `node tools/i18n-merge.mjs` bunları
`en.js` içinde birleştirir.

## Parça biçimi

```json
{
  "exact":    { "Ayarlar": "Settings" },
  "patterns": [["(.+?) sizi dürttü", "$1 nudged you"]]
}
```

- **exact**: metin düğümünün baştaki ve sondaki boşluk atılmış hâli, birebir.
- **patterns**: JavaScript düzenli ifade kaynağı; tüm metne uyar (`^…$` eklenir, `s` ve `u`
  bayraklarıyla). `$1`, `$2`… yakalanan parçalardır. Değişken içeren metinler (ad, sayı, dosya
  adı) için kullanılır. JSON içinde ters bölü iki kez yazılır (`\\d`).
- HTML şablonlarında her etiket metni böler: `<b>${ad}</b> kabul etti` iki ayrı düğümdür
  (`ad` ve `kabul etti`). Anahtar, tarayıcıda oluşacak **tek bir metin düğümünün** içeriğidir.
- `translate="no"` taşıyan öğelerin içi (mesaj balonları gibi) çevrilmez.
