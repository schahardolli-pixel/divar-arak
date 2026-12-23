'use strict';

/*
 * Snapshot builder for Divar Arak real-estate listings.
 *
 * Divar's public API rate-limits heavily, so this builder works in small,
 * paced steps and keeps a local cache between runs:
 *   - every run checks the newest pages for new ads,
 *   - then crawls a limited number of older pages (backfill),
 *   - then fetches full text details for a limited number of ads,
 *   - finally writes static JSON pages into docs/data/.
 * GitHub Actions runs it every 30 minutes, so the snapshot keeps filling up
 * and stays up to date without any server.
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

// One request at a time, lightly spaced, to stay under Divar's rate limit.
const REQUEST_INTERVAL_MS = Number(process.env.REQUEST_INTERVAL_MS || 550);
const REQUEST_TIMEOUT_MS = 20000;
const MAX_RETRIES = 4;

const FRESH_PAGES_PER_RUN = Number(process.env.FRESH_PAGES_PER_RUN || 20);
const BACKFILL_PAGES_PER_RUN = Number(process.env.BACKFILL_PAGES_PER_RUN || 150);
const MAX_BACKFILL_PAGES = Number(process.env.MAX_BACKFILL_PAGES || 2000);
const DETAILS_PER_RUN = Number(process.env.DETAILS_PER_RUN || 1500);
const FIRST_DETAILS_PER_RUN = Number(process.env.FIRST_DETAILS_PER_RUN || 300);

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

let lastRequestAt = 0;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function pace() {
  const now = Date.now();
  const wait = Math.max(0, lastRequestAt + REQUEST_INTERVAL_MS - now);
  if (wait > 0) await sleep(wait);
  lastRequestAt = Date.now();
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
      await pace();
      const response = await fetch(url, {
        ...(options || {}),
        headers: { ...HEADERS, ...((options && options.headers) || {}) },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

      if (response.status === 404 && allowNotFound) {
        await response.text().catch(() => '');
        return null;
      }

      if (response.status === 429) {
        const retryAfter = Number(response.headers.get('retry-after')) || 0;
        await response.text().catch(() => '');
        const error = new Error('HTTP 429');
        error.status = 429;
        error.retryAfterMs = Math.max(retryAfter * 1000, 3000 * attempt);
        throw error;
      }

      if (!response.ok) {
        await response.text().catch(() => '');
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
        const extra = (error && error.retryAfterMs) || 500 * attempt * attempt;
        await sleep(extra);
      }
    }
  }

  throw new Error(`درخواست ناموفق (${label || url}): ${lastError && lastError.message}`);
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
    { label: 'صفحهٔ فهرست' }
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

function makeAd(row) {
  return {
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
}

function updateAdFromRow(ad, row) {
  ad.title = row.title;
  ad.price = row.price;
  ad.highlight = row.highlight;
  ad.location = row.location;
  ad.district = row.district;
  ad.topText = row.topText;
}

function loadCache() {
  const fallback = { order: [], ads: {}, backfill: { started: false, done: false, pagination: null } };

  try {
    const raw = fs.readFileSync(CACHE_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.ads || typeof parsed.ads !== 'object') return fallback;

    const backfill = parsed.backfill && typeof parsed.backfill === 'object'
      ? {
          started: Boolean(parsed.backfill.started),
          done: Boolean(parsed.backfill.done),
          pagination: parsed.backfill.pagination && typeof parsed.backfill.pagination === 'object'
            ? parsed.backfill.pagination
            : null,
        }
      : { started: false, done: false, pagination: null };

    return {
      order: Array.isArray(parsed.order) ? parsed.order.filter((token) => parsed.ads[token]) : [],
      ads: parsed.ads,
      backfill,
    };
  } catch (error) {
    if (error && error.code !== 'ENOENT') {
      console.log('cache read failed, starting fresh:', error.message);
    }
    return fallback;
  }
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
  const oldOrder = cache.order;
  const backfill = cache.backfill;
  const firstRun = Object.keys(ads).length === 0;

  console.log(`cache: ${Object.keys(ads).length} ads, ${oldOrder.length} ordered, backfill done=${backfill.done}`);

  // ---------------------------------------------------------------------
  // 1) Fresh crawl: newest pages, to pick up new ads and list-level edits.
  // ---------------------------------------------------------------------
  const freshTokens = [];
  const freshSet = new Set();
  let freshNewCount = 0;
  let pagination = null;
  let nextPaginationAfterFresh = null;
  let freshReachedEnd = false;

  for (let i = 0; i < FRESH_PAGES_PER_RUN; i += 1) {
    let page;
    try {
      page = await fetchListPage(pagination);
    } catch (error) {
      console.log(`fresh page ${i} failed: ${error.message}`);
      break;
    }

    if (page.rows.length === 0) {
      freshReachedEnd = true;
      break;
    }

    let unknownOnPage = 0;
    for (const row of page.rows) {
      const existing = ads[row.token];
      if (existing) {
        updateAdFromRow(existing, row);
      } else {
        ads[row.token] = makeAd(row);
        unknownOnPage += 1;
        freshNewCount += 1;
      }
    }

    for (const row of page.rows) {
      if (!freshSet.has(row.token) && ads[row.token]) {
        freshSet.add(row.token);
        freshTokens.push(row.token);
      }
    }

    if (unknownOnPage === 0) {
      console.log(`fresh page ${i}: all ads known — caught up`);
      nextPaginationAfterFresh = page.nextPagination;
      break;
    }

    if (!page.hasNext || !page.nextPagination) {
      freshReachedEnd = true;
      break;
    }

    pagination = page.nextPagination;
    nextPaginationAfterFresh = pagination;
  }

  console.log(`fresh: ${freshTokens.length} rows, ${freshNewCount} new ads`);

  // ---------------------------------------------------------------------
  // 2) Backfill: continue crawling older pages, a limited number per run.
  // ---------------------------------------------------------------------
  const backfillNewTokens = [];

  if (freshReachedEnd) {
    backfill.started = true;
    backfill.done = true;
  } else if (!backfill.started) {
    backfill.started = true;
    backfill.pagination = nextPaginationAfterFresh;
  }

  let backfillPages = 0;
  if (!backfill.done && MAX_BACKFILL_PAGES > 0) {
    let cursor = backfill.pagination;
    for (let i = 0; i < BACKFILL_PAGES_PER_RUN; i += 1) {
      let page;
      try {
        page = await fetchListPage(cursor);
      } catch (error) {
        console.log(`backfill page ${i} failed: ${error.message}`);
        break;
      }

      if (page.rows.length === 0) {
        backfill.done = true;
        break;
      }

      for (const row of page.rows) {
        const existing = ads[row.token];
        if (existing) {
          updateAdFromRow(existing, row);
        } else {
          ads[row.token] = makeAd(row);
          backfillNewTokens.push(row.token);
        }
      }

      backfillPages += 1;

      if (!page.hasNext || !page.nextPagination) {
        backfill.done = true;
        break;
      }

      cursor = page.nextPagination;
      backfill.pagination = cursor;
    }
  }

  console.log(`backfill: ${backfillPages} pages, ${backfillNewTokens.length} new ads, done=${backfill.done}`);

  // ---------------------------------------------------------------------
  // 3) Build the final newest-first order.
  // ---------------------------------------------------------------------
  const nextOrder = [];
  const usedTokens = new Set();

  function addToOrder(token) {
    if (!token || !ads[token] || usedTokens.has(token)) return;
    usedTokens.add(token);
    nextOrder.push(token);
  }

  freshTokens.forEach(addToOrder);
  for (const token of oldOrder) {
    if (!freshSet.has(token)) addToOrder(token);
  }
  backfillNewTokens.forEach(addToOrder);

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

  // ---------------------------------------------------------------------
  // 4) Fetch missing full-text details for a limited number of ads.
  //    Always newest-first, so new ads get their details first.
  // ---------------------------------------------------------------------
  const detailsBudget = firstRun ? FIRST_DETAILS_PER_RUN : DETAILS_PER_RUN;
  let detailsTried = 0;
  let detailsOk = 0;
  let detailsGone = 0;
  let detailsFailed = 0;

  for (const token of nextOrder) {
    if (detailsTried >= detailsBudget) break;
    const ad = ads[token];
    if (!ad || ad.details || ad.detailGone) continue;

    detailsTried += 1;

    let detail = null;
    try {
      detail = await fetchDetail(token);
    } catch (error) {
      detailsFailed += 1;
      console.log(`detail failed for ${token}: ${error.message}`);
      continue;
    }

    if (!detail) {
      detailsGone += 1;
      ad.detailGone = true;
      ad.unavailableAfter = new Date(Date.now() + 6 * 3600 * 1000).toISOString();
      continue;
    }

    ad.category = detail.category;
    ad.unavailableAfter = detail.unavailableAfter;
    ad.details = detail.details;
    delete ad.detailGone;
    detailsOk += 1;
  }

  console.log(`details: tried=${detailsTried}, ok=${detailsOk}, gone=${detailsGone}, failed=${detailsFailed}`);

  // ---------------------------------------------------------------------
  // 5) Write the static snapshot.
  // ---------------------------------------------------------------------
  const activeTokens = nextOrder.filter((token) => {
    const ad = ads[token];
    if (!ad) return false;
    if (!ad.unavailableAfter) return true;
    const expires = Date.parse(ad.unavailableAfter);
    return Number.isNaN(expires) || expires > now;
  });

  const activeAds = activeTokens.map((token) => ads[token]);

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

  // ---------------------------------------------------------------------
  // 6) Save the cache for the next run.
  // ---------------------------------------------------------------------
  const cacheOrder = nextOrder.filter((token) => ads[token]);
  fs.mkdirSync(path.dirname(CACHE_PATH), { recursive: true });
  fs.writeFileSync(
    CACHE_PATH,
    JSON.stringify({
      version: 2,
      savedAt: new Date().toISOString(),
      order: cacheOrder,
      ads,
      backfill,
    })
  );

  const seconds = Math.round((Date.now() - startedAt) / 1000);
  console.log(`done in ${seconds}s: ${activeAds.length} active ads, ${filesWritten} files, backfill done=${backfill.done}`);
}

main().catch((error) => {
  console.error(error && error.stack ? error.stack : error);
  process.exit(1);
});
