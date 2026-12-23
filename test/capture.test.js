// Node-Test für capture.js (Unified Capture: Kamera, Galerie, Dokument/PDF)
import assert from 'node:assert/strict';
import {
  CAPTURE_ACCEPT,
  DEFAULT_MAX_BYTES,
  detectCaptureKind,
  resolveCaptureMime,
  validateCaptureFile,
  buildInputAttrs
} from '../capture.js';

// 1. Dateityp-Erkennung inkl. Fallback bei leerem MIME-Type
assert.equal(detectCaptureKind({ name: 'bon.jpg', type: 'image/jpeg' }), 'image');
assert.equal(detectCaptureKind({ name: 'scan.png', type: 'image/png' }), 'image');
assert.equal(detectCaptureKind({ name: 'photo.heic', type: '' }), 'image');
assert.equal(detectCaptureKind({ name: 'rechnung.pdf', type: 'application/pdf' }), 'pdf');
assert.equal(detectCaptureKind({ name: 'rechnung.pdf', type: '' }), 'pdf');
assert.equal(detectCaptureKind({ name: 'rechnung.pdf', type: 'application/octet-stream' }), 'pdf');
assert.equal(detectCaptureKind({ name: 'notes.txt', type: 'text/plain' }), 'unknown');

// 2. MIME-Normalisierung
assert.equal(resolveCaptureMime({ name: 'beleg.pdf', type: '' }), 'application/pdf');
assert.equal(resolveCaptureMime({ name: 'foto.heic', type: 'application/octet-stream' }), 'image/heic');
assert.equal(resolveCaptureMime({ name: 'foto.webp', type: 'image/webp' }), 'image/webp');

// 3. Validierung (leer, zu groß, PDF erlaubt/gesperrt, ungültiges Format)
assert.equal(validateCaptureFile(null).ok, false);
assert.equal(validateCaptureFile({ name: 'empty.jpg', type: 'image/jpeg', size: 0 }).ok, false);
assert.equal(validateCaptureFile({ name: 'huge.pdf', type: 'application/pdf', size: DEFAULT_MAX_BYTES + 1 }).ok, false);
assert.equal(validateCaptureFile({ name: 'ok.pdf', type: 'application/pdf', size: 1024 }, { allowPdf: true }).ok, true);
assert.equal(validateCaptureFile({ name: 'ok.pdf', type: 'application/pdf', size: 1024 }, { allowPdf: false }).ok, false);
assert.equal(validateCaptureFile({ name: 'bad.exe', type: 'application/x-msdownload', size: 512 }).ok, false);
const imgOk = validateCaptureFile({ name: 'bon.png', type: 'image/png', size: 2048 }, { allowPdf: false });
assert.equal(imgOk.ok, true);
assert.equal(imgOk.kind, 'image');
assert.equal(imgOk.mimeType, 'image/png');

// 4. Input-Attribute für die 3 Quellen (nur camera darf capture setzen!)
const camEnv = buildInputAttrs('camera');
assert.equal(camEnv.accept, CAPTURE_ACCEPT.camera);
assert.equal(camEnv.capture, 'environment');

const camUser = buildInputAttrs('camera', { facing: 'user' });
assert.equal(camUser.capture, 'user');

const gal = buildInputAttrs('gallery');
assert.equal(gal.accept, CAPTURE_ACCEPT.gallery);
assert.equal(gal.capture, null);

const doc = buildInputAttrs('document');
assert.equal(doc.accept, CAPTURE_ACCEPT.document);
assert.equal(doc.capture, null);
assert.ok(doc.accept.includes('application/pdf'));
assert.ok(doc.accept.includes('.pdf'));

console.log('capture.test.js OK');
