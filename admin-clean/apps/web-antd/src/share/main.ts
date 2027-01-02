import './share.css';

/**
 * 防御性清理：公开分享页不挂后台壳层。若宿主/构建配置意外把 Vben 的
 * loading 遮罩（#__app-loading__）或后台主题脚本注入到本页，入口启动时立即移除，
 * 避免全屏遮罩盖住公开行程内容。
 */
function stripAdminShellArtifacts(): void {
  for (const node of document.querySelectorAll(
    '#__app-loading__, [data-app-loading], script[src*="_app.config.js"]',
  )) {
    node.remove();
  }
}
stripAdminShellArtifacts();

interface SharedImage {
  attachmentId: string;
  url: string;
}

interface SharedItem {
  period: string;
  kind: string;
  title: string;
  description: null | string;
  startTime: null | string;
  durationMinutes: null | number;
}

interface SharedDay {
  dayIndex: number;
  title: string;
  date: null | string;
  summary: null | string;
  description: null | string;
  accommodation: null | string;
  meals: null | string;
  transport: null | string;
  images: SharedImage[];
  items: SharedItem[];
}

interface SharedCompany {
  companyName: null | string;
  shortName: null | string;
  phone: null | string;
  address: null | string;
  logoUrl: null | string;
}

interface SharedOptions {
  showPrice: boolean;
  showContact: boolean;
  showImages: boolean;
  showDescriptions: boolean;
}

interface SharedPayload {
  entityType: 'order' | 'route';
  title: string;
  daysCount: number;
  departureCity: null | string;
  region: null | string;
  departureDate: null | string;
  returnDate: null | string;
  coverImage: null | SharedImage;
  images: SharedImage[];
  itinerary: SharedDay[];
  price: null | { amount: number; label: string };
  company: SharedCompany;
  contact: null | SharedCompany;
  expiresAt: null | string;
  options: SharedOptions;
}

const PERIOD_LABELS: Record<string, string> = {
  afternoon: '下午',
  all: '全天',
  evening: '晚上',
  morning: '上午',
  noon: '中午',
};

const root = document.querySelector<HTMLElement>('#share-app');

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: null | string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== null && text !== undefined) node.textContent = text;
  return node;
}

function appendText(parent: HTMLElement, tag: 'div' | 'p' | 'span', text: null | string, className?: string) {
  if (!text) return;
  parent.append(el(tag, className, text));
}

function formatMoney(amount: number): string {
  const formatted = new Intl.NumberFormat('zh-CN', {
    maximumFractionDigits: 2,
    minimumFractionDigits: 2,
  }).format(amount);
  return `¥${formatted}`;
}

function formatDateTime(value: null | string): null | string {
  if (!value) return null;
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return value;
  const date = new Date(timestamp);
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

function showState(title: string, text: string, retry = false): void {
  if (!root) return;
  root.replaceChildren();
  const box = el('div', 'share-state');
  box.append(el('h1', 'share-state-title', title));
  box.append(el('p', 'share-state-text', text));
  if (retry) {
    const button = el('button', 'share-chip', '重新加载');
    button.style.border = 'none';
    button.style.cursor = 'pointer';
    button.style.marginTop = '14px';
    button.addEventListener('click', () => {
      void load();
    });
    box.append(button);
  }
  root.append(box);
}

function renderGallery(parent: HTMLElement, images: SharedImage[]) {
  if (images.length === 0) return;
  const gallery = el('div', 'share-gallery');
  for (const image of images) {
    const img = el('img');
    img.src = image.url;
    img.alt = '行程图片';
    img.loading = 'lazy';
    img.decoding = 'async';
    gallery.append(img);
  }
  parent.append(gallery);
}

function renderDay(day: SharedDay): HTMLElement {
  const card = el('article', 'share-day');
  const head = el('div', 'share-day-head');
  head.append(el('span', 'share-day-index', `第 ${day.dayIndex} 天`));
  if (day.title) head.append(el('h3', 'share-day-title', day.title));
  if (day.date) head.append(el('span', 'share-day-date', day.date));
  card.append(head);

  if (day.images.length > 0) renderGallery(card, day.images);
  appendText(card, 'p', day.summary, 'share-summary');
  appendText(card, 'p', day.description, 'share-description');

  const infoRows: Array<[string, null | string]> = [
    ['餐食', day.meals],
    ['住宿', day.accommodation],
    ['交通', day.transport],
  ];
  const hasInfo = infoRows.some(([, value]) => Boolean(value));
  if (hasInfo) {
    const grid = el('div', 'share-info-grid');
    for (const [label, value] of infoRows) {
      if (!value) continue;
      const row = el('div');
      row.append(el('strong', undefined, `${label}：`));
      row.append(document.createTextNode(value));
      grid.append(row);
    }
    card.append(grid);
  }

  if (day.items.length > 0) {
    const list = el('ul', 'share-items');
    for (const item of day.items) {
      const li = el('li', 'share-item');
      const itemHead = el('div', 'share-item-head');
      itemHead.append(el('span', 'share-item-period', PERIOD_LABELS[item.period] ?? '行程'));
      itemHead.append(el('span', undefined, item.title));
      let timeText: null | string = null;
      if (item.startTime) {
        timeText = item.startTime.slice(0, 5);
      } else if (item.durationMinutes !== null && item.durationMinutes !== undefined) {
        timeText = `约 ${item.durationMinutes} 分钟`;
      }
      if (timeText) itemHead.append(el('span', 'share-item-time', timeText));
      li.append(itemHead);
      if (item.description) li.append(el('p', 'share-item-desc', item.description));
      list.append(li);
    }
    card.append(list);
  }
  return card;
}

function renderCompanyHeader(company: SharedCompany): HTMLElement {
  const header = el('header', 'share-header');
  if (company.logoUrl) {
    const logo = el('img');
    logo.src = company.logoUrl;
    logo.alt = '公司标志';
    header.append(logo);
  }
  const name = company.shortName ?? company.companyName ?? '行程分享';
  header.append(el('span', 'share-header-name', name));
  return header;
}

function render(data: SharedPayload): void {
  if (!root) return;
  document.title = `${data.title} - ${data.company.shortName ?? data.company.companyName ?? '行程分享'}`;
  root.replaceChildren();
  const page = el('main', 'share-page');
  page.append(renderCompanyHeader(data.company));

  const hero = el('section', 'share-hero');
  hero.append(el('h1', 'share-title', data.title));
  const meta = el('div', 'share-meta');
  if (data.daysCount > 0) meta.append(el('span', 'share-chip', `${data.daysCount} 天`));
  if (data.departureCity) meta.append(el('span', 'share-chip', `出发地：${data.departureCity}`));
  if (data.region) meta.append(el('span', 'share-chip', data.region));
  if (data.departureDate) {
    const range = data.returnDate
      ? `${data.departureDate} 至 ${data.returnDate}`
      : `出发日期：${data.departureDate}`;
    meta.append(el('span', 'share-chip', range));
  }
  hero.append(meta);
  if (data.coverImage) {
    const cover = el('div', 'share-cover');
    const img = el('img');
    img.src = data.coverImage.url;
    img.alt = `${data.title} 封面`;
    cover.append(img);
    hero.append(cover);
  }
  page.append(hero);

  if (data.images.length > 0) {
    const gallerySection = el('section', 'share-section');
    gallerySection.append(el('h2', 'share-section-title', '行程相册'));
    renderGallery(gallerySection, data.images);
    page.append(gallerySection);
  }

  const itinerarySection = el('section', 'share-section');
  itinerarySection.append(el('h2', 'share-section-title', '行程安排'));
  if (data.itinerary.length === 0) {
    itinerarySection.append(el('p', 'share-state-text', '暂未配置逐日行程'));
  } else {
    for (const day of data.itinerary) itinerarySection.append(renderDay(day));
  }
  page.append(itinerarySection);

  if (data.price) {
    const priceSection = el('section', 'share-section');
    priceSection.append(el('h2', 'share-section-title', '费用'));
    const row = el('div', 'share-price');
    row.append(el('span', undefined, data.price.label));
    row.append(el('span', 'share-price-amount', formatMoney(data.price.amount)));
    priceSection.append(row);
    page.append(priceSection);
  }

  if (data.contact) {
    const contactSection = el('section', 'share-section');
    contactSection.append(el('h2', 'share-section-title', '联系我们'));
    const rows: Array<[string, null | string]> = [
      ['公司', data.contact.companyName ?? data.contact.shortName],
      ['电话', data.contact.phone],
      ['地址', data.contact.address],
    ];
    for (const [label, value] of rows) {
      if (!value) continue;
      const row = el('div', 'share-contact-row');
      row.append(el('strong', undefined, label));
      row.append(document.createTextNode(value));
      contactSection.append(row);
    }
    page.append(contactSection);
  }

  const footer = el('footer', 'share-footer');
  const companyName = data.company.companyName ?? data.company.shortName;
  if (companyName) footer.append(el('div', undefined, companyName));
  const expires = formatDateTime(data.expiresAt);
  if (expires) footer.append(el('div', undefined, `有效期至 ${expires}`));
  page.append(footer);

  root.append(page);
}

async function fetchShared(token: string): Promise<null | SharedPayload> {
  const response = await fetch(`/api/public/shared/${encodeURIComponent(token)}`, {
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) return null;
  const payload = (await response.json()) as SharedPayload;
  if (!payload || typeof payload !== 'object' || typeof payload.title !== 'string') return null;
  return payload;
}

function tokenFromLocation(): null | string {
  const match = /^\/s\/([^/]+)\/?$/.exec(window.location.pathname);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1] ?? '');
  } catch {
    return null;
  }
}

async function load(): Promise<void> {
  const token = tokenFromLocation();
  if (!token) {
    showState('链接无效', '分享链接格式不正确，请向发送者确认。');
    return;
  }
  if (root) {
    root.replaceChildren(el('div', 'share-loading', '正在加载行程…'));
  }
  try {
    const payload = await fetchShared(token);
    if (!payload) {
      showState('分享链接已失效', '链接可能已过期、被撤销，或行程已取消。');
      return;
    }
    render(payload);
  } catch {
    showState('加载失败', '暂时无法读取行程，请稍后重试。', true);
  }
}

void load();
