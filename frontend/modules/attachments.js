const activeUrls = new Map();

/** Load private inline images with the same bearer credential as other API reads. */
export const loadPrivateAttachments = async (root, token, fetcher = fetch) => {
  for (const [image, url] of activeUrls) {
    if (image.isConnected) continue;
    URL.revokeObjectURL(url);
    activeUrls.delete(image);
  }
  if (!token) return;
  for (const image of root.querySelectorAll('img[data-private-attachment]:not([data-loaded])')) {
    image.dataset.loaded = 'loading';
    try {
      const response = await fetcher(`/attachments/${image.dataset.privateAttachment}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!response.ok) throw new Error('Attachment unavailable');
      const url = URL.createObjectURL(await response.blob());
      if (!image.isConnected) {
        URL.revokeObjectURL(url);
        continue;
      }
      image.src = url;
      image.dataset.loaded = 'true';
      activeUrls.set(image, url);
    } catch {
      image.dataset.loaded = 'error';
      image.alt = image.alt ? `${image.alt} (image unavailable)` : 'Image unavailable';
    }
  }
};
