// ============================================================
// KINDADY'S E-TAIL — shared runtime (Firebase init, auth, cart,
// toasts, Paystack config + currency helpers)
// ============================================================

const KINDADY_STORE_ID = 'nkTkXPtioyPeZcm3sGKUOSUOMEp1';

const firebaseConfig = {
    apiKey: "AIzaSyC4DHI8aBVY4JjTvJ-r-TGIDPsewtEWxzU",
    authDomain: "silent-depth.firebaseapp.com",
    projectId: "silent-depth",
    storageBucket: "silent-depth.appspot.com"
};

firebase.initializeApp(firebaseConfig);
const db = firebase.firestore();
const auth = firebase.auth();

// ===== CLOUDINARY (uploads — same CDN as the rest of the platform) =====
// Plaza store logo/banner + product photos use the 'volant_mall' unsigned
// preset. 'profile_pics' is used ONLY by user profile/avatar uploads.
const CLOUDINARY_CONFIG = {
    cloudName: 'dzoq4pgjn',
    uploadPreset: 'volant_mall',
    folder: 'volant-mall'
};

async function uploadToCloudinary(file) {
    const fd = new FormData();
    fd.append('file', file);
    fd.append('upload_preset', CLOUDINARY_CONFIG.uploadPreset);
    if (CLOUDINARY_CONFIG.folder) fd.append('folder', CLOUDINARY_CONFIG.folder);
    const res = await fetch(`https://api.cloudinary.com/v1_1/${CLOUDINARY_CONFIG.cloudName}/image/upload`, {
        method: 'POST',
        body: fd
    });
    if (!res.ok) {
        throw new Error('Upload failed (' + res.status + ')');
    }
    const data = await res.json();
    if (!data.secure_url) {
        throw new Error((data.error && data.error.message) || 'Upload failed');
    }
    return data.secure_url;
}

// ===== PAYSTACK =====
const PAYSTACK_API_BASE = '/api';
const PAYSTACK_PUBLIC_KEY_FALLBACK = 'pk_test_bb3ad148c0a7d606e75a5c93efcfe820f9ca74a2';
let PAYSTACK_PUBLIC_KEY = '';

function isDevMode() {
    return location.protocol === 'file:' ||
        location.hostname === 'localhost' ||
        location.hostname === '127.0.0.1';
}

// ===== STORE MANAGER ENTRY =====
// Only Kindady's own account can open the seller workbench.
function goSell(event) {
    if (event) event.preventDefault();
    if (!currentUser) { requireAuth('/'); return false; }
    location.href = currentUser.uid === KINDADY_STORE_ID ? '/manage' : '/';
    return false;
}

async function loadPaystackConfig() {
    if (!PAYSTACK_PUBLIC_KEY) PAYSTACK_PUBLIC_KEY = PAYSTACK_PUBLIC_KEY_FALLBACK;
    try {
        const res = await fetch(PAYSTACK_API_BASE + '/plaza-paystack-config');
        if (!res.ok) return;
        const data = await res.json();
        if (data && data.publicKey) PAYSTACK_PUBLIC_KEY = data.publicKey;
    } catch (_) {}
}

// ===== AUTH =====
let currentUser = null;
let userData = null;

async function approveKindadyPendingProducts() {
    try {
        const snap = await db.collection('mall-products')
            .where('ownerId', '==', KINDADY_STORE_ID)
            .get();
        const pending = snap.docs.filter(doc => (doc.data() || {}).status === 'pending');
        await Promise.all(pending.map(doc => {
            const product = doc.data() || {};
            return doc.ref.update({
                status: Number(product.stock) > 0 ? 'active' : 'stockout',
                approvedAt: firebase.firestore.FieldValue.serverTimestamp()
            });
        }));
    } catch (e) {
        console.warn('Could not auto-approve pending products:', e);
    }
}

auth.onAuthStateChanged(async (user) => {
    currentUser = user;
    if (user) {
        try {
            const snap = await db.collection('users').doc(user.uid).get();
            userData = snap.exists ? snap.data() : null;
        } catch (e) {
            console.warn('Error loading user doc:', e);
            userData = null;
        }
        if (user.uid === KINDADY_STORE_ID) approveKindadyPendingProducts();
    } else {
        userData = null;
    }
    renderAvatar();
    updateMobileNavAuth();
    if (typeof onAppAuthChange === 'function') onAppAuthChange(user);
});

function renderAvatar() {
    const el = document.getElementById('userBtn');
    const menu = document.getElementById('accountMenu');
    if (!currentUser) {
        if (el) {
            el.style.background = 'transparent';
            el.style.width = 'auto';
            el.style.height = 'auto';
            el.style.borderRadius = '999px';
            el.innerHTML = 'Log in'; el.style.padding='0.45rem .9rem'; el.style.border='1px solid var(--line)'; el.style.color='var(--primary)'; el.style.fontWeight='700'; el.style.fontSize='.82rem';
            el.title = 'Log in';
        }
        if (menu) menu.innerHTML = '';
        return;
    }
    if (el) { el.style.width=''; el.style.height=''; el.style.borderRadius=''; el.style.padding=''; el.style.border=''; el.style.fontWeight=''; el.style.fontSize=''; }
    const photoURL = (userData && (userData.cachedAvatarURL || userData.photoURL)) || currentUser.photoURL || null;
    if (el) {
        const displayName = (userData && (userData.username || userData.displayName)) || currentUser.displayName || (currentUser.email ? currentUser.email.split('@')[0] : '') || 'User';
        el.title = currentUser.email || 'Account';
        if (photoURL) {
            el.style.background = '';
            el.innerHTML = `<img src="${escapeHtml(photoURL)}" alt="" style="width:100%;height:100%;object-fit:cover;" onerror="avatarImgError(this)">`;
        } else {
            el.innerHTML = `<span style="color:white;font-size:0.75rem;font-weight:700;line-height:1;">${getInitials(displayName)}</span>`;
            el.style.background = colorFromName(displayName);
        }
    }
    if (!menu) return;
    const displayName = (userData && (userData.username || userData.displayName)) || currentUser.displayName || (currentUser.email ? currentUser.email.split('@')[0] : '') || 'User';
    const email = currentUser.email || '';
    menu.innerHTML = `
        <div class="acct-head">
            <div class="acct-pic">${photoURL ? `<img src="${escapeHtml(photoURL)}" alt="" onerror="avatarImgError(this)">` : `<span>${escapeHtml(getInitials(displayName))}</span>`}</div>
            <div class="acct-id">
                <div class="acct-name">${escapeHtml(displayName)}</div>
                ${email ? `<div class="acct-email">${escapeHtml(email)}</div>` : ''}
            </div>
        </div>
        <hr>
        <button class="acct-item" onclick="toggleAccountMenu(); signOutUser();"><i class="fas fa-sign-out-alt"></i> Sign out</button>
        <small class="acct-foot">Signed in on Kindady's e-tail</small>`;
}

function avatarImgError(img) {
    const el = (img && (img.closest('#userBtn') || img.closest('.acct-pic'))) || null;
    if (!el) return;
    if (!currentUser) {
        renderAvatar();
        return;
    }
    const name = (userData && (userData.username || userData.displayName)) || currentUser.displayName || (currentUser.email ? currentUser.email.split('@')[0] : '') || 'U';
    el.innerHTML = `<span style="color:white;font-size:0.75rem;font-weight:700;line-height:1;">${getInitials(name)}</span>`;
    el.style.background = colorFromName(name);
}

let accountMenuWasOpen = false;

function toggleAccountMenu(forceClose) {
    if (!currentUser) { requireAuth(); return; }
    const menu = document.getElementById('accountMenu');
    if (!menu) return;
    if (forceClose || menu.classList.contains('open')) menu.classList.remove('open');
    else menu.classList.add('open');
}

function accountClick() {
    if (currentUser) toggleAccountMenu();
    else requireAuth();
}

document.addEventListener('click', function (e) {
    if (e.target.closest('#userBtnWrap')) return;
    const menu = document.getElementById('accountMenu');
    if (menu && menu.classList.contains('open')) menu.classList.remove('open');
});

// ===== MOBILE NAV (burger menu) =====
function initMobileNav() {
    const toggle = document.getElementById('menuToggle');
    const links = document.getElementById('navLinks');
    if (!toggle || !links) return;
    toggle.addEventListener('click', function (e) {
        e.stopPropagation();
        const open = links.classList.toggle('open');
        toggle.innerHTML = open ? '<i class="fas fa-times"></i>' : '<i class="fas fa-bars"></i>';
    });
    document.addEventListener('click', function (e) {
        if (e.target.closest('#navLinks') || e.target.closest('#menuToggle')) return;
        if (links.classList.contains('open')) {
            links.classList.remove('open');
            toggle.innerHTML = '<i class="fas fa-bars"></i>';
        }
    });
    const signOutLink = document.getElementById('mobileSignOutBtn');
    if (signOutLink) signOutLink.addEventListener('click', function (e) {
        e.preventDefault();
        links.classList.remove('open');
        toggle.innerHTML = '<i class="fas fa-bars"></i>';
        signOutUser();
    });
}

function updateMobileNavAuth() {
    const redirect = encodeURIComponent((location.pathname + location.search + location.hash) || '/');
    const signInLink = document.getElementById('mobileSignInBtn');
    const signOutLink = document.getElementById('mobileSignOutBtn');
    const topLogin = document.getElementById('mobileLoginTop');
    const userWrap = document.getElementById('userBtnWrap');
    if (signInLink) { signInLink.style.display = currentUser ? 'none' : ''; if (!currentUser) signInLink.href = '/login?platform=mall&redirect=' + redirect; }
    if (topLogin) { topLogin.style.display = currentUser ? 'none' : 'inline-flex'; if (!currentUser) topLogin.href = '/login?platform=mall&redirect=' + redirect; }
    if (userWrap) userWrap.style.display = currentUser ? '' : (window.innerWidth<=720?'none':''); document.documentElement.setAttribute('data-auth', currentUser?'in':'out');
    if (signOutLink) signOutLink.style.display = currentUser ? '' : 'none';
    const sellLink = document.querySelector('.nav-selllink');
    const myStoreLink = document.querySelector('.nav-mystore');
    const isKindady = !!(currentUser && currentUser.uid === KINDADY_STORE_ID);
    if (sellLink) sellLink.style.display = 'none';
    if (myStoreLink) {
        myStoreLink.style.display = isKindady ? '' : 'none';
        myStoreLink.href = '/manage';
    }
}

initMobileNav();

function requireAuth(redirect) {
    const target = redirect || (location.pathname + location.search + location.hash) || '/';
    window.location.href = '/login?platform=mall&redirect=' + encodeURIComponent(target);
}

function signOutUser() {
    if (auth && auth.signOut) {
        auth.signOut().then(() => {
            showToast('Signed out.', 'info');
            renderAvatar();
        }).catch(e => console.error(e));
    }
}

// ===== TOAST =====
let toastTimeout = null;
function showToast(message, type = 'info') {
    const msg = String(message || '');
    const log = type === 'error' ? console.error : type === 'success' ? console.info : console.log;
    log('[toast:' + type + ']', msg);
    try { window.__lastToast = { type, message: msg, at: new Date().toISOString() }; } catch(_) {}
    const toast = document.getElementById('toast');
    if (!toast) { alert(msg); return; }
    toast.textContent = msg;
    toast.style.background = type === 'error' ? '#b76e4b' : (type === 'success' ? '#28a745' : '#4b2aad');
    toast.classList.add('active');
    if (toastTimeout) clearTimeout(toastTimeout);
    toastTimeout = setTimeout(() => toast.classList.remove('active'), type === 'error' ? 12000 : 4000);
}

// ===== CART (shared across pages) =====
const PLAZA_CART_KEY = 'volant_mall_cart';
const PLAZA_CART_COUNT_KEY = 'volant_mall_cart_count';

function getCartItems() {
    try { return JSON.parse(localStorage.getItem(PLAZA_CART_KEY)) || []; } catch (e) { return []; }
}
function saveCartItems(items) {
    localStorage.setItem(PLAZA_CART_KEY, JSON.stringify(items));
    localStorage.setItem(PLAZA_CART_COUNT_KEY, String(items.reduce((s, it) => s + (it.qty || 1), 0)));
    updateCartBadge();
}
function getCartCount() {
    try { return parseInt(localStorage.getItem(PLAZA_CART_COUNT_KEY) || '0', 10) || 0; } catch (e) { return 0; }
}
function updateCartBadge() {
    const count=getCartCount();
    const b = document.getElementById('cartCount');
    if (b) b.textContent = count;
    document.querySelectorAll('[data-cart-count]').forEach(el=>{el.textContent=count; el.style.display=count>0?'grid':'none';});
}
function addToCart(product, qty, fulfillment) {
    const items = getCartItems();
    const existing = items.find(it => it.id === product.id && it.fulfillment === fulfillment);
    if (existing) {
        existing.qty = Math.min((existing.qty || 1) + qty, (product.stock || 99));
    } else {
        items.push({
            id: product.id,
            title: product.title,
            price: Number(product.price) || 0,
            currency: product.currency || 'GHS',
            qty: qty,
            sellerId: product.ownerId,
            sellerName: product.storeName || 'Store',
            sellerSub: product.subaccountCode || '',
            cat: product.category || 'other',
            image: (product.images && product.images[0]) || '',
            fulfillment: fulfillment,
            pickupLocation: product.pickupLocation || '',
            deliveryFee: product.delivery ? (Number(product.deliveryFee) || 0) : 0,
            allowsPickup: !!product.pickup,
            allowsDelivery: !!product.delivery
        });
    }
    saveCartItems(items);
}
function changeCartQty(id, delta) {
    const items = getCartItems();
    const it = items.find(x => x.id === id);
    if (!it) return;
    it.qty = Math.max(1, Math.min(it.qty + delta, 50));
    saveCartItems(items);
    renderCart && renderCart();
}
function removeCartItem(id) {
    saveCartItems(getCartItems().filter(x => x.id !== id));
    renderCart && renderCart();
    if (typeof syncCartButtons === 'function') syncCartButtons();
}

// ===== HELPERS =====
function escapeHtml(str) {
    return String(str == null ? '' : str)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function formatGHS(n) {
    const v = Number(n) || 0;
    return 'GHS ' + v.toLocaleString('en', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function getInitials(name) {
    if (!name || name === 'Anonymous') return '?';
    const parts = name.trim().split(' ');
    if (parts.length === 1) return parts[0].substring(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}
function colorFromName(name) {
    if (!name) return '#4b2aad';
    let hash = 0;
    for (let i = 0; i < name.length; i++) {
        hash = name.charCodeAt(i) + ((hash << 5) - hash);
    }
    const hue = Math.abs(hash) % 360;
    return `hsl(${hue}, 65%, 50%)`;
}
const PLAZA_CATEGORIES = [
    { key: 'beauty', label: 'Beauty & Hair' },
    { key: 'fashion', label: 'Fashion (Clothes & Shoes)' },
    { key: 'electronics', label: 'Electronics & Gadgets' },
    { key: 'home', label: 'Home & Kitchen' },
    { key: 'food', label: 'Food & Drinks' },
    { key: 'accessories', label: 'Accessories' },
    { key: 'health', label: 'Health' },
    { key: 'digital', label: 'Digital Products' },
    { key: 'books', label: 'Books & Stationery' },
    { key: 'baby', label: 'Baby & Kids' },
    { key: 'sports', label: 'Sports & Fitness' },
    { key: 'pets', label: 'Pets & Supplies' },
    { key: 'services', label: 'Services' },
    { key: 'groceries', label: 'Groceries' },
    { key: 'other', label: 'Other' }
];

// ===== WISHLIST =====
const PLAZA_WISHLIST_KEY = 'volant_mall_wishlist';
function getWishlist() {
    try { return JSON.parse(localStorage.getItem(PLAZA_WISHLIST_KEY)) || []; } catch (e) { return []; }
}
function saveWishlist(list) {
    localStorage.setItem(PLAZA_WISHLIST_KEY, JSON.stringify(list));
}
function toggleWish(id) {
    const list = getWishlist();
    const on = list.includes(id);
    if (on) saveWishlist(list.filter(x => x !== id));
    else saveWishlist([...list, id]);
    refreshWishButtons();
    return !on;
}
function isWished(id) {
    return getWishlist().includes(id);
}
function refreshWishButtons() {
    document.querySelectorAll('.wish-btn').forEach(btn => {
        const id = btn.getAttribute('data-wish-id');
        if (!id) return;
        const on = isWished(id);
        btn.classList.toggle('on', on);
        btn.title = on ? 'Remove from wishlist' : 'Save to wishlist';
    });
}

// ===== PWA INSTALL PROMPT =====
const INSTALL_PROMPT_KEY = 'kindady_install_prompt_v2_seen_at';
const INSTALL_PROMPT_INTERVAL = 12 * 60 * 60 * 1000;
let deferredInstallPrompt = null;

function isAppInstalled() {
    return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
}

function isIosDevice() {
    return /iphone|ipad|ipod/i.test(navigator.userAgent);
}

function canOfferInstall() {
    if (isAppInstalled()) return false;
    try {
        const seen = Number(localStorage.getItem(INSTALL_PROMPT_KEY) || 0);
        return !seen || (Date.now() - seen) >= INSTALL_PROMPT_INTERVAL;
    } catch (e) {
        return true;
    }
}

function markInstallPromptSeen() {
    try { localStorage.setItem(INSTALL_PROMPT_KEY, String(Date.now())); } catch (e) {}
}

function getInstallBackdrop() {
    let b = document.getElementById('installPromptBackdrop');
    if (!b) {
        b = document.createElement('div');
        b.id = 'installPromptBackdrop';
        b.className = 'install-prompt-backdrop';
        b.addEventListener('click', () => hideInstallPrompt(true));
        document.body.appendChild(b);
    }
    return b;
}

function removeInstallPrompt() {
    const el = document.getElementById('installPrompt');
    if (el) el.remove();
    const b = document.getElementById('installPromptBackdrop');
    if (b) b.remove();
}

function hideInstallPrompt(remember) {
    if (remember) markInstallPromptSeen();
    const el = document.getElementById('installPrompt');
    if (!el) return;
    el.classList.remove('show');
    const b = document.getElementById('installPromptBackdrop');
    if (b) b.classList.remove('show');
    setTimeout(() => {
        if (el && !el.classList.contains('show')) el.remove();
        if (b && !b.classList.contains('show')) b.remove();
    }, 220);
}

function showInstallPrompt() {
    if (isAppInstalled() || !canOfferInstall()) return;
    const ios = isIosDevice();
    const native = !!deferredInstallPrompt;
    if (!native && !ios) return;
    const backdrop = getInstallBackdrop();
    let el = document.getElementById('installPrompt');
    if (!el) {
        el = document.createElement('div');
        el.id = 'installPrompt';
        el.className = 'install-prompt';
        el.setAttribute('role', 'dialog');
        el.setAttribute('aria-modal', 'true');
        el.setAttribute('aria-label', 'Install Kindady');
        const copy = native
            ? 'Shop faster from your home screen.'
            : 'Tap the Share button, then choose Add to Home Screen.';
        el.innerHTML = `
            <img src="icons/kindady-icon.png" alt="" class="install-prompt-icon">
            <div class="install-prompt-copy">
                <strong>Install Kindady</strong>
                <span>${copy}</span>
            </div>
            <button type="button" class="install-prompt-btn" id="installNow">${native ? 'Install' : 'Got it'}</button>
            <button type="button" class="install-prompt-close" id="installLater" aria-label="Not now">&times;</button>
        `;
        document.body.appendChild(el);
        el.querySelector('#installNow').addEventListener('click', async () => {
            if (!deferredInstallPrompt) {
                hideInstallPrompt(true);
                return;
            }
            const promptEvent = deferredInstallPrompt;
            deferredInstallPrompt = null;
            hideInstallPrompt(true);
            try {
                promptEvent.prompt();
                await promptEvent.userChoice;
            } catch (e) {}
        });
        el.querySelector('#installLater').addEventListener('click', () => hideInstallPrompt(true));
    }
    requestAnimationFrame(() => {
        el.classList.add('show');
        backdrop.classList.add('show');
    });
    markInstallPromptSeen();
}

document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const el = document.getElementById('installPrompt');
    if (el && el.classList.contains('show')) hideInstallPrompt(true);
});

window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => setTimeout(showInstallPrompt, 1200), { once: true });
    } else {
        setTimeout(showInstallPrompt, 1200);
    }
});

window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    markInstallPromptSeen();
    hideInstallPrompt(false);
    removeInstallPrompt();
});

// iOS Safari never fires beforeinstallprompt, so show the Add to Home Screen hint.
if (isIosDevice() && !isAppInstalled() && canOfferInstall()) {
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => setTimeout(showInstallPrompt, 2200), { once: true });
    } else {
        setTimeout(showInstallPrompt, 2200);
    }
}

// ===== SERVICE WORKER (offline shell) =====
if ('serviceWorker' in navigator && location.protocol === 'https:') {
    window.addEventListener('load', () => {
        navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(e => console.warn('SW registration failed:', e));
    });
}

// ===== TOPBAR SEARCH =====
function initTopbarSearch() {
    const form = document.getElementById('topbarSearch');
    const toggle = document.getElementById('searchToggleBtn');
    const close = document.getElementById('searchCloseBtn');
    const input = document.getElementById('searchInput');
    if (!form) return;
    if (toggle) toggle.addEventListener('click', () => {
        form.classList.add('open');
        if (input) input.focus();
    });
    if (close) close.addEventListener('click', () => {
        form.classList.remove('open');
        if (input) input.blur();
    });
    document.addEventListener('click', (e) => {
        if (window.innerWidth > 720 || !form.classList.contains('open')) return;
        if (form.contains(e.target) || (toggle && toggle.contains(e.target))) return;
        form.classList.remove('open');
    });
}

// ===== STORE SOCIALS =====
function normalizeStoreSocials(data) {
    const items = [
        ['website', data.website, 'fas fa-globe', 'Website'],
        ['instagram', data.instagram, 'fab fa-instagram', 'Instagram'],
        ['facebook', data.facebook, 'fab fa-facebook-f', 'Facebook'],
        ['tiktok', data.tiktok, 'fab fa-tiktok', 'TikTok'],
        ['x', data.x || data.twitter, 'fab fa-x-twitter', 'X'],
        ['whatsapp', data.whatsapp, 'fab fa-whatsapp', 'WhatsApp']
    ];
    return items.filter(([, url]) => /^https?:\/\//i.test(String(url || '').trim()));
}
function renderFootSocials(data) {
    document.querySelectorAll('#footSocials').forEach(el => {
        const links = normalizeStoreSocials(data || {});
        el.innerHTML = links.map(([, url, icon, label]) => `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" aria-label="${label}" title="${label}"><i class="${icon}"></i></a>`).join('');
        el.style.display = links.length ? 'flex' : 'none';
    });
}
async function loadStoreSocials() {
    const els = document.querySelectorAll('#footSocials');
    if (!els.length) return;
    try {
        const cached = JSON.parse(localStorage.getItem('kindady_store_socials') || 'null');
        if (cached && cached.data) renderFootSocials(cached.data);
    } catch (e) {}
    try {
        if (typeof db === 'undefined' || !db) return;
        const snap = await db.collection('mall-sellers').doc(KINDADY_STORE_ID).get();
        if (!snap.exists) return;
        const data = snap.data() || {};
        renderFootSocials(data);
        localStorage.setItem('kindady_store_socials', JSON.stringify({ ts: Date.now(), data }));
    } catch (e) {}
}


const MOON_SVG="<svg xmlns='http://www.w3.org/2000/svg' width='22' height='22' fill='none' stroke='currentColor' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round' viewBox='0 0 24 24' aria-hidden='true'><path d='M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z'/></svg>";
const SUN_SVG="<svg xmlns='http://www.w3.org/2000/svg' width='22' height='22' fill='none' stroke='currentColor' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round' viewBox='0 0 24 24' aria-hidden='true'><circle cx='12' cy='12' r='5'/><path d='M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42'/></svg>";
function initTheme(){const t=localStorage.getItem('kindady_theme')||(window.matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'); document.documentElement.setAttribute('data-theme',t); updateThemeBtn(t);} 
function toggleTheme(){const cur=document.documentElement.getAttribute('data-theme')==='dark'?'light':'dark'; localStorage.setItem('kindady_theme',cur); document.documentElement.setAttribute('data-theme',cur); updateThemeBtn(cur);} 
function updateThemeBtn(t){document.querySelectorAll('[data-theme-btn]').forEach(b=>{const i=b.querySelector('.theme-icon'); if(i) i.innerHTML=t==='dark'?SUN_SVG:MOON_SVG; b.setAttribute('aria-pressed',t==='dark'); b.title=t==='dark'?'Light mode':'Dark mode';}); document.querySelectorAll('[data-theme-toggle]').forEach(b=>{b.innerHTML=t==='dark'?SUN_SVG:MOON_SVG; b.title=t==='dark'?'Light mode':'Dark mode';});}
initTheme();
document.addEventListener('DOMContentLoaded', ()=>updateThemeBtn(document.documentElement.getAttribute('data-theme')||'light'));

function slugify(s){return String(s||'').toLowerCase().trim().replace(/[^a-z0-9]+/g,'-').replace(/(^-|-$)/g,'')||'product';}
function shortSlug(s){const parts=slugify(s).split('-').filter(Boolean); let out=parts.slice(0,5).join('-'); if(out.length>45) out=out.slice(0,45).replace(/-+$/,''); return out||'product';}
function shortId(id){return String(id||'').replace(/[^a-zA-Z0-9]/g,'').slice(0,3).toLowerCase();}
function productHref(p){const slug=p.slug||shortSlug(p.title||'product'); const sid=shortId(p.id); return '/details.html?product='+encodeURIComponent(slug+(sid?'--'+sid:''));}
// ===== INIT =====
document.addEventListener('DOMContentLoaded', () => {
    updateCartBadge();
    
loadPaystackConfig();
    renderAvatar();
    initTopbarSearch();
    loadStoreSocials();
    const year = document.getElementById('copyright-year');
    if (year) year.textContent = new Date().getFullYear();
});