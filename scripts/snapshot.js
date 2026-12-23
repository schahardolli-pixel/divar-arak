'use strict';

/*
 * Snapshot builder for Divar Arak real-estate listings.
 *
 * - Crawls the whole "real-estate" listing stream of city Arak (id 15),
 *   newest first, using Divar's public API.
 * - Fetches full text details (description, facts, features) once per ad and
 *   keeps them in a local cache between runs, so hourly updates stay fast.
 * - Writes static JSON pages into docs/data/<category>/<page>.json, ready for
 *   GitHub Pages.
 */

const fs = require('fs');
const path = require('path');

const CITY_ID = '15';
const ROOT = path.resolve(__dirname, '..');
const DOCS_DATA = path.join(ROOT, 'docs', 'data');
const CACHE_PATH = process.env.SNAPSHOT_CACHE
  ? path.resolve(process.env.SNAPSHOT_CACHE)
  : path.join(ROOT, '.cache', 'snapshot-cache.json');

const PAGE_SIZE = 24;
const DETAIL_CONCURRENCY = Number(process.env.DETAIL_CONCURRENCY || 10);
const REQUEST_TIMEOUT_MS = 20000;
const MAX_LIST_PAGES = Number(process.env.MAX_LIST_PAGES || 1500);
const MAX_RETRIES = 4;

const HEADERS = {
  'content-type': 'application/json',
  accept: 'application/json',
  origin: 'https://divar.ir',
  referer: 'https://divar.ir/',
  'accept-encoding': 'identity',
  'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) DivarArakSnapshot/1.0',
};

const SEARCH_URL = 'https://api.divar.ir/v8/postlist/w/search';
const POST_BASE = 'https://api.divar.ir/v8/posts-v2/web/';

// Each category: slug, title, and (for "all of group" chips) the leaf slugs it contains.
const CATEGORIES = [
  { slug: 'real-estate', title: 'همهٔ آگهی‌های املاک', leaves: null },
  { slug: 'apartment-sell', title: 'فروش آپارتمان' },
  { slug: 'residential-sell', title: 'همهٔ فروش مسکونی', leaves: ['apartment-sell', 'house-villa-sell', 'plot-old'] },
  { slug: 'house-villa-sell', title: 'فروش خانه و ویلا' },
  { slug: 'plot-old', title: 'زمین و ملک کلنگی' },
  { slug: 'apartment-rent', title: 'اجارهٔ آپارتمان' },
  { slug: 'residential-rent', title: 'همهٔ اجارهٔ مسکونی', leaves: ['apartment-rent', 'house-villa-rent'] },
  { slug: 'house-villa-rent', title: 'اجارهٔ خانه و ویلا' },
  { slug: 'commercial-sell', title: 'فروش اداری و تجاری', leaves: ['office-sell', 'shop-sell', 'industry-agriculture-business-sell'] },
  { slug: 'office-sell', title: 'دفتر کار، اتاق اداری، مطب' },
  { slug: 'shop-sell', title: 'مغازه و غرفه' },
  { slug: 'industry-agriculture-business-sell', title: 'صنعتی، کشاورزی، تجاری' },
  { slug: 'commercial-rent', title: 'اجارهٔ اداری و تجاری', leaves: ['office-rent', 'shop-rent', 'industry-agriculture-business-rent'] },
  { slug: 'office-rent', title: 'اجارهٔ دفتر کار، اتاق اداری، مطب' },
  { slug: 'shop-rent', title: 'اجارهٔ مغازه و غرفه' },
  { slug: 'industry-agriculture-business-rent', title: 'اجارهٔ صنعتی، کشاورزی، تجاری' },
  { slug: 'real-estate-services', title: 'پروژه‌های ساخت‌وساز', leaves: ['partnership', 'presell'] },
  { slug: 'partnership', title: 'مشارکت در ساخت' },
  { slug: 'presell', title: 'پیش‌فروش' },
  { slug: 'temporary-rent', title: 'اجارهٔ کوتاه‌مدت', leaves: ['suite-apartment', 'villa', 'workspace'] },
  { slug: 'suite-apartment', title: 'آپارتمان و سوئیت' },
  { slug: 'villa', title: 'ویلا و باغ' },
  { slug: 'workspace', title: 'دفتر کار و فضای آموزشی' },
];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function clean(value) {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number') return String(value);
  return '';
}

async function requestJson(url, options, { allowNotFound = false, label = '' } = {}) {
  let lastError = null;

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt += 1) {
    try {
      const response = await fetch(url, {
        ...(options || {}),
        headers: { ...HEADERS, ...((options && options.headers) || {}) },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

      if (response.status === 404 && allowNotFound) return null;

      if (!response.ok) {
        const error = new Error(`HTTP ${response.status}`);
        error.status = response.status;
        throw error;
      }

      const text = await response.text();
      return JSON.parse(text);
    } catch (error) {
      lastError = error;
      const status = error && error.status;
      const retriable = !status || status === 429 || status >= 500;
      if (!retriable) throw error;
      if (attempt < MAX_RETRIES) {
        await sleep(400 * attempt * attempt);
      }
    }
  }

  throw new Error(`درخواست ناموفق (${label || url}): ${lastError && lastError.message}`);
}

async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let nextIndex = 0;

  async function run() {
    for (;;) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= items.length) return;
      results[index] = await worker(items[index], index);
    }
  }

  const workers = [];
  const count = Math.min(Math.max(1, limit), items.length);
  for (let i = 0; i < count; i += 1) workers.push(run());
  await Promise.all(workers);
  return results;
}

function parseListRow(widget) {
  const data = (widget && widget.data) || {};
  const token = clean(data.token);
  if (!token) return null;

  const action = data.action || {};
  const payload = action.payload || {};
  const webInfo = payload.web_info || {};

  return {
    token,
    title: clean(data.title),
    price: clean(data.middle_description_text),
    highlight: clean(data.red_text),
    location: clean(data.bottom_description_text),
    district: clean(webInfo.district_persian),
    topText: clean(data.top_description_text),
  };
}

function parseDetails(root) {
  const out = { subtitle: '', description: '', dateText: '', facts: [], features: [], chips: [] };
  const factKeys = new Set();
  const featureKeys = new Set();
  const chipKeys = new Set();

  function addFact(rawTitle, rawValue) {
    const title = clean(rawTitle);
    const value = clean(rawValue);
    if (!title || !value) return;
    const key = title + '\u0000' + value;
    if (factKeys.has(key)) return;
    factKeys.add(key);
    out.facts.push([title, value]);
  }

  function addFeature(rawTitle) {
    const title = clean(rawTitle);
    if (!title || featureKeys.has(title)) return;
    featureKeys.add(title);
    out.features.push(title);
  }

  function addChip(rawText) {
    const text = clean(rawText);
    if (!text || chipKeys.has(text)) return;
    chipKeys.add(text);
    out.chips.push(text);
  }

  function collect(widgets) {
    (Array.isArray(widgets) ? widgets : []).forEach((widget) => {
      if (!widget) return;
      const type = widget.widget_type || '';
      const data = widget.data || {};

      if (type === 'UNEXPANDABLE_ROW') {
        addFact(data.title, data.value);
      } else if (type === 'GROUP_INFO_ROW') {
        (Array.isArray(data.items) ? data.items : []).forEach((item) => {
          if (item) addFact(item.title, item.value);
        });
      } else if (type === 'FEATURE_ROW') {
        addFeature(data.title);
      } else if (type === 'GROUP_FEATURE_ROW') {
        (Array.isArray(data.items) ? data.items : []).forEach((item) => {
          if (item) addFeature(item.title);
        });
      } else if (type === 'WRAPPER_ROW') {
        const chips = data.chip_list && Array.isArray(data.chip_list.chips) ? data.chip_list.chips : [];
        chips.forEach((chip) => {
          if (chip) addChip(chip.text);
        });
      } else if (type === 'SELECTOR_ROW') {
        const payload = data.action && data.action.payload ? data.action.payload : {};
        const modal = payload.modal_page || {};
        collect(modal.widget_list);
      }
    });
  }

  const sections = Array.isArray(root.sections) ? root.sections : [];
  sections.forEach((section) => {
    if (!section) return;
    const name = section.section_name || '';
    const widgets = Array.isArray(section.widgets) ? section.widgets : [];

    if (name === 'TITLE') {
      widgets.forEach((widget) => {
        if (!widget || widget.widget_type !== 'EXPANDABLE_SECTION') return;
        const data = widget.data || {};
        const subtitle = clean(data.title);
        if (subtitle) out.subtitle = subtitle;

        const dates = [];
        (Array.isArray(data.widget_list) ? data.widget_list : []).forEach((inner) => {
          if (!inner || inner.widget_type !== 'DESCRIPTION_ROW') return;
          const text = clean(inner.data && inner.data.text);
          if (text) dates.push(text);
        });
        if (dates.length) out.dateText = dates.join('\n');
      });
    } else if (name === 'DESCRIPTION') {
      const parts = [];
      widgets.forEach((widget) => {
        if (!widget || widget.widget_type !== 'DESCRIPTION_ROW') return;
        const text = clean(widget.data && widget.data.text);
        if (text) parts.push(text);
      });
      if (parts.length) out.description = parts.join('\n\n');
    } else {
      collect(widgets);
    }
  });

  return out;
}

async function fetchListPage(pagination) {
  const body = {
    city_ids: [CITY_ID],
    search_data: {
      form_data: {
        data: {
          category: { str: { value: 'real-estate' } },
        },
      },
    },
  };
  if (pagination) body.pagination_data = pagination;

  const root = await requestJson(
    SEARCH_URL,
    { method: 'POST', body: JSON.stringify(body) },
    { label: ' صفحهٔ فهرست' }
  );

  const widgets = Array.isArray(root.list_widgets) ? root.list_widgets : [];
  const rows = [];
  widgets.forEach((widget) => {
    if (!widget || widget.widget_type !== 'POST_ROW') return;
    const row = parseListRow(widget);
    if (row) rows.push(row);
  });

  const paginationRoot = root.pagination || {};
  const next = paginationRoot.data && typeof paginationRoot.data === 'object' ? paginationRoot.data : null;
  const hasNext = Boolean(paginationRoot.has_next_page) && Boolean(next);

  return { rows, nextPagination: next, hasNext };
}

async function fetchDetail(token) {
  const root = await requestJson(
    POST_BASE + encodeURIComponent(token),
    { method: 'GET' },
    { allowNotFound: true, label: 'جزئیات ' + token }
  );
  if (!root || typeof root !== 'object') return null;

  const seo = root.seo || {};
  return {
    category: clean(root.category),
    unavailableAfter: clean(seo.unavailable_after || seo.unavailableAfter),
    details: parseDetails(root),
  };
}

function loadCache() {
  try {
    const raw = fs.readFileSync(CACHE_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && parsed.ads && typeof parsed.ads === 'object') {
      return {
        order: Array.isArray(parsed.order) ? parsed.order : [],
        ads: parsed.ads,
      };
    }
  } catch (error) {
    if (error && error.code !== 'ENOENT') {
      console.log('cache read failed, starting fresh:', error.message);
    }
  }
  return { order: [], ads: {} };
}

function outputRow(ad) {
  return {
    token: ad.token,
    title: ad.title || '',
    price: ad.price || '',
    highlight: ad.highlight || '',
    location: ad.location || '',
    district: ad.district || '',
    topText: ad.topText || '',
    category: ad.category || '',
    details: ad.details || null,
  };
}

async function main() {
  const startedAt = Date.now();
  const cache = loadCache();
  const ads = cache.ads;
  const knownOrder = cache.order.filter((token) => ads[token]);

  console.log(`cache: ${Object.keys(ads).length} ads, ${knownOrder.length} ordered`);
  console.log('crawling newest real-estate pages until reaching known ads...');

  const crawledTokens = [];
  const crawledSet = new Set();
  let pagination = null;
  let pageIndex = 0;
  let listPagesFetched = 0;
  let freshAdsFetched = 0;

  while (pageIndex < MAX_LIST_PAGES) {
    let page;
    try {
      page = await fetchListPage(pagination);
    } catch (error) {
      console.log(`list page ${pageIndex} failed: ${error.message} — stopping with collected data`);
      break;
    }
    listPagesFetched += 1;

    if (page.rows.length === 0) {
      console.log(`page ${pageIndex}: no rows — stop`);
      break;
    }

    const unknownRows = [];
    for (const row of page.rows) {
      const existing = ads[row.token];
      if (existing) {
        existing.title = row.title;
        existing.price = row.price;
        existing.highlight = row.highlight;
        existing.location = row.location;
        existing.district = row.district;
        existing.topText = row.topText;
      } else {
        unknownRows.push(row);
      }
    }

    if (unknownRows.length > 0) {
      console.log(`page ${pageIndex}: ${unknownRows.length} new ads — fetching details`);
      await mapLimit(unknownRows, DETAIL_CONCURRENCY, async (row) => {
        let detail = null;
        try {
          detail = await fetchDetail(row.token);
        } catch (error) {
          console.log(`detail failed for ${row.token}: ${error.message}`);
        }

        const ad = {
          token: row.token,
          title: row.title,
          price: row.price,
          highlight: row.highlight,
          location: row.location,
          district: row.district,
          topText: row.topText,
          category: '',
          unavailableAfter: '',
          details: null,
        };

        if (detail) {
          ad.category = detail.category;
          ad.unavailableAfter = detail.unavailableAfter;
          ad.details = detail.details;
        } else {
          // Deleted or unavailable ad: keep it briefly, then let it drop out.
          ad.unavailableAfter = new Date(Date.now() + 6 * 3600 * 1000).toISOString();
        }

        ads[row.token] = ad;
        freshAdsFetched += 1;
      });
    }

    for (const row of page.rows) {
      const ad = ads[row.token];
      if (ad && !crawledSet.has(row.token)) {
        crawledSet.add(row.token);
        crawledTokens.push(row.token);
      }
    }

    if (unknownRows.length === 0) {
      console.log(`page ${pageIndex}: all ads known — stop`);
      break;
    }

    if (!page.hasNext || !page.nextPagination) {
      console.log(`page ${pageIndex}: last page — stop`);
      break;
    }

    pagination = page.nextPagination;
    pageIndex += 1;
  }

  console.log(`list pages fetched: ${listPagesFetched}, new ads: ${freshAdsFetched}`);

  // Merge crawl order with previous order; keep cache order for older ads.
  const mergedOrder = crawledTokens.slice();
  for (const token of knownOrder) {
    if (!crawledSet.has(token) && ads[token]) mergedOrder.push(token);
  }

  // Prune ads that expired long ago to keep the cache small.
  const now = Date.now();
  const purgeBefore = now - 2 * 24 * 3600 * 1000;
  for (const token of Object.keys(ads)) {
    const ad = ads[token];
    if (!ad.unavailableAfter) continue;
    const expires = Date.parse(ad.unavailableAfter);
    if (!Number.isNaN(expires) && expires < purgeBefore) {
      delete ads[token];
    }
  }

  const activeTokens = mergedOrder.filter((token) => {
    const ad = ads[token];
    if (!ad) return false;
    if (!ad.unavailableAfter) return true;
    const expires = Date.parse(ad.unavailableAfter);
    return Number.isNaN(expires) || expires > now;
  });

  const activeAds = activeTokens.map((token) => ads[token]);
  console.log(`active ads: ${activeAds.length}`);

  // Prepare output directory.
  fs.rmSync(DOCS_DATA, { recursive: true, force: true });
  fs.mkdirSync(DOCS_DATA, { recursive: true });

  const categoryMeta = [];
  let filesWritten = 0;

  for (const category of CATEGORIES) {
    let items;
    if (category.slug === 'real-estate' && !category.leaves) {
      items = activeAds;
    } else if (category.leaves) {
      const leaves = new Set(category.leaves);
      items = activeAds.filter((ad) => leaves.has(ad.category));
    } else {
      items = activeAds.filter((ad) => ad.category === category.slug);
    }

    const dir = path.join(DOCS_DATA, category.slug);
    fs.mkdirSync(dir, { recursive: true });

    const pageCount = Math.ceil(items.length / PAGE_SIZE);
    for (let page = 0; page < pageCount; page += 1) {
      const chunk = items.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
      fs.writeFileSync(
        path.join(dir, `${page}.json`),
        JSON.stringify({ rows: chunk.map(outputRow) })
      );
      filesWritten += 1;
    }

    categoryMeta.push({
      slug: category.slug,
      title: category.title,
      pages: pageCount,
      count: items.length,
    });

    console.log(`category ${category.slug}: ${items.length} ads, ${pageCount} pages`);
  }

  const index = {
    updatedAt: new Date().toISOString(),
    city: 'اراک',
    totalAds: activeAds.length,
    categories: categoryMeta,
  };
  fs.writeFileSync(path.join(DOCS_DATA, 'index.json'), JSON.stringify(index));
  filesWritten += 1;

  // Save cache for the next run.
  fs.mkdirSync(path.dirname(CACHE_PATH), { recursive: true });
  fs.writeFileSync(
    CACHE_PATH,
    JSON.stringify({
      version: 1,
      savedAt: new Date().toISOString(),
      order: activeTokens,
      ads,
    })
  );

  const seconds = Math.round((Date.now() - startedAt) / 1000);
  console.log(`done in ${seconds}s: ${activeAds.length} ads, ${filesWritten} files`);
}

main().catch((error) => {
  console.error(error && error.stack ? error.stack : error);
  process.exit(1);
});
