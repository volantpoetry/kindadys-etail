const fs = require('fs');
const path = require('path');

const STORE_ID = 'nkTkXPtioyPeZcm3sGKUOSUOMEp1';
const PROJECT_ID = 'silent-depth';
const FIREBASE_API_KEY = process.env.FIREBASE_API_KEY || 'AIzaSyC4DHI8aBVY4JjTvJ-r-TGIDPsewtEWxzU';
const BRAND = "Kindady's e-tail";
const LOGO = '/images/kindady-logo.png';
const ICON = '/icons/kindady-icon.png';
const DESCRIPTION = "Shop beauty, fashion, accessories and everyday essentials handpicked by Kindady. Pay securely with Mobile Money or card in Ghana.";
const FIRESTORE_BASE = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents`;

function slugify(s){return String(s||"").toLowerCase().trim().replace(/[^a-z0-9]+/g,"-").replace(/(^-|-$)/g,"")||"product";}
function shortSlug(s){const parts=slugify(s).split("-").filter(Boolean); let out=parts.slice(0,5).join("-"); if(out.length>45) out=out.slice(0,45).replace(/-+$/,""); return out||"product";}
function shortId(id){return String(id||"").replace(/[^a-zA-Z0-9]/g,"").slice(0,3).toLowerCase();}
function productHref(p){const slug=p.slug||shortSlug(p.title||"product"); const sid=shortId(p.id); return "/details.html?product="+encodeURIComponent(slug+(sid?"--"+sid:""));}
function escapeHtml(value) {
    return String(value == null ? '' : value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function escapeAttrUrl(value) {
    return String(value == null ? '' : value).replace(/'/g, '%27').replace(/"/g, '%22');
}

function formatGHS(value) {
    const amount = Number(value) || 0;
    return 'GHS ' + amount.toLocaleString('en', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function parseValue(value) {
    if (!value || typeof value !== 'object') return value;
    if ('nullValue' in value) return null;
    if ('stringValue' in value) return value.stringValue;
    if ('booleanValue' in value) return value.booleanValue;
    if ('integerValue' in value) return Number(value.integerValue);
    if ('doubleValue' in value) return Number(value.doubleValue);
    if ('timestampValue' in value) return value.timestampValue;
    if ('referenceValue' in value) return value.referenceValue;
    if ('bytesValue' in value) return value.bytesValue;
    if ('geoPointValue' in value) return value.geoPointValue;
    if ('arrayValue' in value) {
        return Array.isArray(value.arrayValue.values)
            ? value.arrayValue.values.map(parseValue)
            : [];
    }
    if ('mapValue' in value) return parseFields(value.mapValue.fields || {});
    return value;
}

function parseFields(fields) {
    const out = {};
    Object.keys(fields || {}).forEach((key) => {
        out[key] = parseValue(fields[key]);
    });
    return out;
}

function parseDocument(document) {
    if (!document) return null;
    const data = parseFields(document.fields || {});
    const name = document.name || '';
    data.id = name.split('/').pop();
    return data;
}

function timestampMs(value) {
    if (!value) return 0;
    if (typeof value === 'string') {
        const parsed = Date.parse(value);
        return Number.isNaN(parsed) ? 0 : parsed;
    }
    if (typeof value === 'object') {
        if (typeof value.seconds === 'number') return value.seconds * 1000;
        if (typeof value._seconds === 'number') return value._seconds * 1000;
    }
    return 0;
}

function normalizeProduct(product) {
    const category = product.category || 'other';
    const categories = Array.isArray(product.categories) && product.categories.length
        ? product.categories
        : [category];
    return {
        id: product.id,
        title: product.title || 'Product',
        price: Number(product.price) || 0,
        category: category,
        categories: categories,
        customCategory: product.customCategory || '',
        tags: Array.isArray(product.tags) ? product.tags : [],
        images: Array.isArray(product.images) ? product.images : [],
        ownerId: product.ownerId || STORE_ID,
        storeName: product.storeName || BRAND,
        status: product.status || 'active',
        stock: Number(product.stock) || 0,
        ratingSum: Number(product.ratingSum) || 0,
        ratingCount: Number(product.ratingCount) || 0,
        description: product.description || '',
        delivery: !!product.delivery,
        pickup: !!product.pickup,
        deliveryFee: Number(product.deliveryFee) || 0,
        pickupLocation: product.pickupLocation || '',
        currency: product.currency || 'GHS',
        saleCount: Number(product.saleCount) || 0,
        createdAt: timestampMs(product.createdAt),
        preorder: !!product.preorder,
        deliveryRegions: Array.isArray(product.deliveryRegions) ? product.deliveryRegions : []
    };
}

async function fetchJson(url, options, timeoutMs) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs || 7000);
    try {
        const response = await fetch(url, Object.assign({}, options, { signal: controller.signal }));
        if (!response.ok) {
            const text = await response.text().catch(() => '');
            throw new Error(`Firestore request failed (${response.status}): ${text.slice(0, 180)}`);
        }
        return await response.json();
    } finally {
        clearTimeout(timer);
    }
}

async function loadStore() {
    const url = `${FIRESTORE_BASE}/mall-sellers/${encodeURIComponent(STORE_ID)}?key=${encodeURIComponent(FIREBASE_API_KEY)}`;
    const body = await fetchJson(url, { method: 'GET' });
    return parseDocument(body);
}

async function loadProducts() {
    const url = `${FIRESTORE_BASE}:runQuery?key=${encodeURIComponent(FIREBASE_API_KEY)}`;
    const body = {
        structuredQuery: {
            from: [{ collectionId: 'mall-products' }],
            where: {
                fieldFilter: {
                    field: { fieldPath: 'ownerId' },
                    op: 'EQUAL',
                    value: { stringValue: STORE_ID }
                }
            },
            limit: 100
        }
    };
    const rows = await fetchJson(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
    });
    return (Array.isArray(rows) ? rows : [])
        .map((row) => parseDocument(row.document))
        .filter(Boolean)
        .map(normalizeProduct)
        .filter((product) => ['active', 'stockout', 'approved'].includes(product.status))
        .sort((a, b) => b.createdAt - a.createdAt);
}

async function loadData() {
    const [storeResult, productResult] = await Promise.allSettled([loadStore(), loadProducts()]);
    return {
        store: storeResult.status === 'fulfilled' ? storeResult.value : null,
        products: productResult.status === 'fulfilled' ? productResult.value : [],
        errors: [
            storeResult.status === 'rejected' ? String(storeResult.reason && storeResult.reason.message || storeResult.reason) : null,
            productResult.status === 'rejected' ? String(productResult.reason && productResult.reason.message || productResult.reason) : null
        ].filter(Boolean)
    };
}

function categoryLabel(key) {
    const labels = {
        beauty: 'Beauty & Hair',
        fashion: 'Fashion',
        electronics: 'Electronics & Gadgets',
        home: 'Home & Kitchen',
        food: 'Food & Drinks',
        accessories: 'Accessories',
        health: 'Health',
        digital: 'Digital Products',
        books: 'Books & Stationery',
        baby: 'Baby & Kids',
        sports: 'Sports & Fitness',
        pets: 'Pets & Supplies',
        services: 'Services',
        groceries: 'Groceries',
        other: 'Other'
    };
    return labels[key] || 'Other';
}

function starsHtml(rating) {
    const full = Math.round(Number(rating) || 0);
    let stars = '';
    for (let i = 1; i <= 5; i++) stars += `<span class="${i <= full ? '' : 'off'}">★</span>`;
    return `<span class="stars">${stars}</span>`;
}

function productCardHtml(product) {
    const isPreorder = !!product.preorder;
    const out = !isPreorder && (product.status === 'stockout' || product.stock <= 0);
    const rating = product.ratingCount > 0 ? (product.ratingSum / product.ratingCount) : 0;
    const id = encodeURIComponent(product.id);
    const categoryTag = escapeHtml(product.customCategory || categoryLabel(product.category || (product.categories || [])[0] || 'other'));
            const stockLabel = out ? 'Out of stock' : (isPreorder ? 'Preorder' : (product.stock > 0 && product.stock < 10 ? `Only ${product.stock} left` : 'In stock'));
    const image = product.images && product.images[0]
        ? `<img src="${escapeHtml(product.images[0])}" loading="lazy" alt="${escapeHtml(product.title)}">`
        : '<div class="ph"><i class="fas fa-box-open"></i></div>';
    return `
            <article class="pcard" data-product-id="${escapeHtml(product.id)}">
                <a class="thumb" href="details.html?id=${id}">
                    ${image}
                </a>
                <button class="wish-btn" data-wish-id="${escapeHtml(product.id)}" onclick="toggleWish('${escapeHtml(product.id)}');return false;" title="Save to wishlist"><i class="fas fa-heart"></i></button>
                <div class="body">
                    <div class="p-cats"><span class="cat">${categoryTag}</span></div>
                    <a class="ptitle" href="details.html?id=${id}">${escapeHtml(product.title)}</a>
                    ${rating > 0 ? `<div class="p-rating">${starsHtml(rating)} <span class="r-num">${rating.toFixed(1)} (${product.ratingCount})</span></div>` : ''}
                    <div class="price-row">
                        <span class="price">${formatGHS(product.price)}</span>
                    </div>
                    <div class="pcard-action-row">
                        <span class="stock-tag ${out ? 'out' : isPreorder ? 'preorder' : ''}">${stockLabel}</span>
                        <button class="pcard-cart-icon" data-cart-id="${escapeHtml(product.id)}" onclick="addProductToCart('${escapeHtml(product.id)}', this)" ${out ? 'disabled' : ''} aria-label="${out ? 'Unavailable' : isPreorder ? 'Preorder' : 'Add to cart'}" title="${out ? 'Unavailable' : isPreorder ? 'Preorder' : 'Add to cart'}"><i class="fas fa-cart-plus"></i></button>
                    </div>
                </div>
            </article>`;
}

function socialLinksHtml(data) {
    const items = [
        ['website', data.website, 'fas fa-globe', 'Website'],
        ['instagram', data.instagram, 'fab fa-instagram', 'Instagram'],
        ['facebook', data.facebook, 'fab fa-facebook-f', 'Facebook'],
        ['tiktok', data.tiktok, 'fab fa-tiktok', 'TikTok'],
        ['x', data.x || data.twitter, 'fab fa-x-twitter', 'X'],
        ['whatsapp', data.whatsapp, 'fab fa-whatsapp', 'WhatsApp']
    ].filter(([, url]) => /^https?:\/\//i.test(String(url || '').trim()));
    return items.map(([, url, icon, label]) => `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}"><i class="${icon}"></i></a>`).join('');
}

function storeBannerHtml(store, products) {
    const data = store || {};
    const name = BRAND;
    const bioText = data.bio || 'Thoughtfully curated beauty, fashion and everyday essentials ? delivered across Ghana or ready for pickup.';
    const bio = escapeHtml(bioText).replace(/(\s*Every product is hand-selected with care and consideration, focusing on pieces that work beautifully for Ghanaian lifestyles\.?)/i, '<span class="s-bio-extra">$1</span>');
    const logo = data.logoUrl || LOGO;
    const count = products.length;
    const location = data.city ? `<span><i class="fas fa-map-marker-alt"></i> ${escapeHtml(data.city)}${data.location ? ' ? ' + escapeHtml(data.location) : ''}</span>` : '';
    const category = `<span><i class="fas fa-tag"></i> ${escapeHtml(data.customCategory || categoryLabel(data.category || 'other'))}</span>`;
    const banner = data.bannerUrl
        ? ` style="--banner-bg:url('${escapeAttrUrl(data.bannerUrl)}');"`
        : '';
    return `
                <div class="store-banner ${data.bannerUrl ? 'has-banner' : ''}"${banner}>
                    <div class="store-banner-inner">
                        <div class="s-avatar">${logo ? `<img src="${escapeHtml(logo)}" alt="${escapeHtml(name)}">` : escapeHtml(name.charAt(0))}</div>
                        <div>
                            <h1>${escapeHtml(name)}</h1>
                            <div class="s-bio">${bio}</div>
                            <div class="s-meta">
                                ${location}
                                ${category}
                                <span><i class="fas fa-box-open"></i> ${count} product${count === 1 ? '' : 's'}</span>
                            </div>
                        </div>
                    </div>
                </div>`;
}

function emptyGridHtml() {
    return '<div class="empty-state" style="grid-column:1/-1"><i class="fas fa-box-open"></i><p>Kindady is adding products right now. Please check back soon.</p></div>';
}

function buildSeo(data, origin) {
    const store = data.store || {};
    const products = data.products || [];
    const firstImage = products.find((product) => product.images && product.images[0]);
    const title = `${BRAND} — Shop beauty, fashion & essentials in Ghana`;
    const description = (store.bio ? String(store.bio).slice(0, 180) : DESCRIPTION);
    const image = (firstImage && firstImage.images[0]) || LOGO;
    const url = `${origin || 'https://kindady-etail.vercel.app'}/`;
    return { title, description, image, url };
}

function buildHtml(template, data, origin) {
    const products = (data && data.products) || [];
    const seo = buildSeo(data || {}, origin);
    const productsJson = JSON.stringify(products).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
    const storeJson = JSON.stringify((data && data.store) || {}).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
    const cards = products.length ? products.map(productCardHtml).join('') : emptyGridHtml();

    let html = template;
    html = html.replace(/<title[\s\S]*?<\/title>/i, `<title>${escapeHtml(seo.title)}</title>`);
    html = html.replace(/<meta\s+name="description"[^>]*>/i, `<meta name="description" content="${escapeHtml(seo.description)}">`);
    html = html.replace(/<meta\s+property="og:title"[^>]*>/i, `<meta property="og:title" content="${escapeHtml(seo.title)}">`);
    html = html.replace(/<meta\s+property="og:description"[^>]*>/i, `<meta property="og:description" content="${escapeHtml(seo.description)}">`);
    html = html.replace(/<meta\s+property="og:image"[^>]*>/i, `<meta property="og:image" content="${escapeHtml(seo.image)}">`);
    html = html.replace(/<meta\s+property="og:url"[^>]*>/i, `<meta property="og:url" content="${escapeHtml(seo.url)}">`);
    html = html.replace(/<link\s+rel="canonical"[^>]*>/i, `<link rel="canonical" href="${escapeHtml(seo.url)}">`);
    const socials = socialLinksHtml((data && data.store) || {});
    html = html.replace('<!--SSR_STORE_BANNER-->', storeBannerHtml(data && data.store, products));
    html = html.replace(/<!--SSR_PRODUCT_GRID_START-->[\s\S]*?<!--SSR_PRODUCT_GRID_END-->/, cards);
    html = html.replace(/<div class="foot-socials" id="footSocials"><\/div>/, `<div class="foot-socials" id="footSocials" style="${socials ? 'display:flex' : 'display:none'}">${socials}</div>`);
    html = html.replace('<a class="foot-contact" href="mailto:kindadyetail@gmail.com">Email Us</a>', '<a href="mailto:kindadyetail@gmail.com">Email Us</a>\n                <a class="foot-contact" href="tel:+233595736002"><i class="fas fa-phone"></i> +233 59 573 6002</a>');
    html = html.replace(/<script\s+id="ssr-products"\s+type="application\/json">[\s\S]*?<\/script>/i, `<script id="ssr-products" type="application/json">${productsJson}</script>`);
    html = html.replace(/<script\s+id="ssr-store"\s+type="application\/json">[\s\S]*?<\/script>/i, `<script id="ssr-store" type="application/json">${storeJson}</script>`);

    const jsonLd = {
        '@context': 'https://schema.org',
        '@type': 'Store',
        name: BRAND,
        description: seo.description,
        url: seo.url,
        image: seo.image,
        logo: seo.image,
        address: {
            '@type': 'PostalAddress',
            addressCountry: 'GH',
            addressLocality: (data && data.store && data.store.city) || 'Ghana'
        }
    };
    html = html.replace('</head>', `<script type="application/ld+json">${JSON.stringify(jsonLd).replace(/</g, '\\u003c')}</script>\n</head>`);
    return html;
}

function readTemplate() {
    return fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
}

module.exports = {
    STORE_ID,
    BRAND,
    LOGO,
    ICON,
    DESCRIPTION,
    loadData,
    buildHtml,
    readTemplate,
    normalizeProduct,
    escapeHtml
};
