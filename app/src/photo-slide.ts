export function slideDimensionsFromImg(img: { naturalWidth: number; naturalHeight: number }): { w: number; h: number } | null {
  if (img.naturalWidth > 0 && img.naturalHeight > 0) {
    return { w: img.naturalWidth, h: img.naturalHeight };
  }
  return null;
}

/** What PhotoSwipe needs for one carousel slide: the large photo and its size. */
export function slideItemData<T extends Record<string, unknown>>(
  itemData: T,
  slide: {
    dataset: Record<string, string | undefined>;
    querySelector(selector: string): { naturalWidth: number; naturalHeight: number } | null;
  },
): T {
  const out: Record<string, unknown> = { ...itemData };
  const src = slide.dataset.pswpSrc ?? out.src;
  if (src) out.src = src;
  const img = slide.querySelector("img");
  const fromImg = img ? slideDimensionsFromImg(img) : null;
  const width = fromImg?.w || Number(slide.dataset.pswpWidth) || 0;
  const height = fromImg?.h || Number(slide.dataset.pswpHeight) || 0;
  if (width > 0 && height > 0) {
    out.width = width;
    out.height = height;
    out.w = width;
    out.h = height;
  }
  return out as T;
}
