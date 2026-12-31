import auth from './authManager.js';
import { button, element } from './listing.js';

// Blobs are short lived and protected by the same access token as the booking.
// Removing a version, changing a slide or leaving the list releases its URL.
class AdMedia extends HTMLElement {
  async connectedCallback() {
    this.controller = new AbortController();
    const { signal } = this.controller;
    this.textContent = 'Loading media…';
    try {
      const file = this.file instanceof File ? this.file : await auth.fetch(
        this.url + '/files/' + this.file.id, { responseType: 'blob', signal });
      if (signal.aborted) return;
      const type = file.type.split('/')[0];
      const media = element(type === 'image' ? 'img' : type === 'audio' ? 'audio' : 'video');
      if (type === 'image') media.alt = 'Ad image';
      else {
        media.controls = true;
        media.preload = 'metadata';
      }
      media.addEventListener('error', () => {
        if (!signal.aborted) this.textContent = this.unavailable || 'This file cannot be previewed in your browser.';
      });
      this.src = URL.createObjectURL(file);
      media.src = this.src;
      this.replaceChildren(media);
    } catch (error) {
      if (signal.aborted) return;
      if (error.status === 401) return location.replace('login.html');
      this.textContent = this.unavailable || 'Could not load the ad file. Refresh bookings to retry.';
    }
  }

  disconnectedCallback() {
    this.controller?.abort();
    if (this.src) URL.revokeObjectURL(this.src);
  }
}
customElements.define('ad-media', AdMedia);

export function adPreview(format, url, version, unavailable) {
  const panel = element('section', null, 'ad-preview ' + format);
  panel.setAttribute('aria-label', 'Ad preview');
  const media = element('div', null, 'ad-visual');
  const title = element('h4');
  const copy = element('p');
  const link = element('a', null, 'ad-cta');
  const destination = element('span', null, 'ad-address');
  link.target = '_blank';
  link.rel = 'noopener noreferrer nofollow';
  const actions = element('div', null, 'ad-target');
  actions.append(link, destination);
  const header = element('div', null, 'ad-header');
  header.append(element('strong', 'Sponsored'), element('span', format));
  panel.append(header, media, title, copy, actions);

  function setText(ad) {
    title.textContent = ad.headline || 'Your headline';
    copy.textContent = ad.body || 'Your ad text will appear here.';
    link.textContent = ad.cta || 'Learn more';
    link.removeAttribute('href');
    destination.textContent = ad.landing_url || 'Destination URL';
    try {
      const target = new URL(ad.landing_url);
      if (/^https?:\/\/[^/?#]/i.test(ad.landing_url) && !/[\s\\\x00-\x1f\x7f]/.test(ad.landing_url) &&
          !target.username && !target.password && target.href.length <= 2048) {
        link.href = target.href;
        destination.textContent = target.href;
      }
    } catch { /* The destination may be incomplete while typing. */ }
  }

  function setFiles(files) {
    media.hidden = !files.length;
    media.replaceChildren();
    if (!files.length) return;
    let index = 0;
    const frame = element('div');
    media.append(frame);
    const count = element('span');
    count.setAttribute('aria-live', 'polite');
    function show(step) {
      index = (index + step + files.length) % files.length;
      count.textContent = (index + 1) + ' / ' + files.length;
      const asset = element('ad-media');
      asset.url = url;
      asset.file = files[index];
      asset.unavailable = unavailable;
      frame.replaceChildren(asset);
    }
    show(0);
    if (files.length > 1) {
      const nav = element('div', null, 'row slide-controls');
      nav.append(button('Previous image', () => show(-1)), count, button('Next image', () => show(1)));
      media.append(nav);
    }
  }

  setText(version || {});
  setFiles(version?.files || []);
  return { panel, setText, setFiles };
}
