// ============================================================
// FILE: lib/plaza-admin.js
// ============================================================
// Shared Firebase Admin bootstrap for Volant Plaza serverless
// functions. Initialised lazily and only when a function needs
// it, so API routes that don't touch Firestore stay fast.
//
// Kept OUTSIDE api/ so Vercel does not count it as a serverless
// function (Hobby plan caps deployments at 12 functions).
//
// Service account JSON goes in Vercel env var as:
//   FIREBASE_SERVICE_ACCOUNT / SERVICE_ACCOUNT / SERVICE_ACCOUNT_KEY
// Value may be raw JSON or base64-encoded JSON.
// ============================================================

let app = null;
let firebaseAdmin = null;

function loadAdmin() {
    if (firebaseAdmin && app) return firebaseAdmin;
    try {
        firebaseAdmin = require('firebase-admin');
    } catch (err) {
        throw new Error('firebase-admin is not installed. Add it to dependencies before deploying.');
    }
    if (firebaseAdmin.apps && firebaseAdmin.apps.length) {
        app = firebaseAdmin.apps[0];
        return firebaseAdmin;
    }

    const rawCandidates = [
        process.env.SERVICE_ACCOUNT_KEY,
        process.env.SERVICE_ACCOUNT,
        process.env.FIREBASE_SERVICE_ACCOUNT,
        process.env.GOOGLE_CREDENTIALS
    ].filter(Boolean);

    const candidates = [];
    for (const raw of rawCandidates) {
        const value = String(raw).trim();
        if (!value) continue;
        candidates.push(value);
        try {
            const decoded = Buffer.from(value, 'base64').toString('utf8').trim();
            if (decoded && decoded !== value) candidates.push(decoded);
        } catch (_) { /* ignore */ }
    }

    if (candidates.length === 0) {
        throw new Error('Firebase Admin SDK is not configured. Set FIREBASE_SERVICE_ACCOUNT or SERVICE_ACCOUNT_KEY.');
    }

    let parsed = null;
    for (const text of candidates) {
        try {
            const candidate = JSON.parse(text);
            if (candidate && candidate.project_id) { parsed = candidate; break; }
        } catch (_) { /* try next */ }
    }

    if (!parsed || !parsed.project_id) {
        throw new Error('Service account env is not valid JSON/base64 service account JSON.');
    }
    if (typeof parsed.private_key === 'string') {
        parsed.private_key = parsed.private_key.replace(/\\n/g, '\n');
    }

    app = firebaseAdmin.initializeApp({
        credential: firebaseAdmin.credential.cert(parsed),
        projectId: parsed.project_id
    });
    return firebaseAdmin;
}

function db() {
    return loadAdmin().firestore();
}

// Verify a Firebase ID token and return the decoded UID, or throw.
async function verifyToken(idToken) {
    if (!idToken) throw new Error('Missing auth token');
    const admin = loadAdmin();
    const decoded = await admin.auth().verifyIdToken(String(idToken));
    if (!decoded || !decoded.uid) throw new Error('Invalid token');
    return decoded;
}

async function isAdminUser(uid) {
    const admDoc = await db().collection('admins').doc(uid).get();
    return admDoc.exists;
}

module.exports = { db, verifyToken, isAdminUser, loadAdmin };
