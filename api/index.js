const express = require('express');
const multer = require('multer');
const fs = require('fs');
const path = require('path');

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, '..', 'public')));

// Batas ukuran file maksimal 50 MB
const MAX_FILE_SIZE = 50 * 1024 * 1024;

// Upload lokal disimpan sementara di memori
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_SIZE }
});

// Cek apakah sedang memakai Vercel Blob atau penyimpanan lokal
const useBlob = () => Boolean(process.env.BLOB_READ_WRITE_TOKEN);
const LOCAL_ROOT = process.env.VERCEL
  ? path.join('/tmp', 'storage')
  : path.join(__dirname, '..', 'storage');

const DEFAULT_BUCKETS = [
  'bucket-akademik',
  'bucket-dosen',
  'bucket-materi',
  'bucket-administrasi',
  'bucket-arsip'
];

const sanitizeName = (name = '') =>
  name.trim().replace(/[^a-zA-Z0-9._-]/g, '-').replace(/^\.+/, '');

const normalizePrefix = (prefix = '') =>
  prefix
    .split('/')
    .map((p) => sanitizeName(p))
    .filter(Boolean)
    .join('/');

async function getBlobSdk() {
  return import('@vercel/blob');
}

function ensureLocalDefaults() {
  if (!fs.existsSync(LOCAL_ROOT)) {
    fs.mkdirSync(LOCAL_ROOT, { recursive: true });
  }
  for (const b of DEFAULT_BUCKETS) {
    const dir = path.join(LOCAL_ROOT, b);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  }
}

function scanLocalFiles(dir, baseDir = dir) {
  let results = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = path.relative(baseDir, full).replace(/\\/g, '/');
    if (entry.isDirectory()) {
      results.push({ type: 'folder', path: rel + '/', size: 0 });
      results = results.concat(scanLocalFiles(full, baseDir));
    } else if (entry.name !== '.keep') {
      const stat = fs.statSync(full);
      results.push({
        type: 'file',
        path: rel,
        size: stat.size,
        uploadedAt: stat.mtime.toISOString()
      });
    }
  }
  return results;
}

// Info mode penyimpanan untuk frontend
app.get('/api/config', (req, res) => {
  res.json({
    mode: useBlob() ? 'blob' : 'local',
    maxUploadMB: 50
  });
});

// Token endpoint untuk Client Upload Vercel Blob (tembus batas 4,5 MB)
app.post('/api/blob/upload', async (req, res) => {
  try {
    const { handleUpload } = await import('@vercel/blob/client');
    const jsonResponse = await handleUpload({
      body: req.body,
      request: req,
      onBeforeGenerateToken: async () => ({
        maximumSizeInBytes: MAX_FILE_SIZE,
        allowOverwrite: true,
        allowedContentTypes: [
          'application/pdf',
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'application/msword',
          'application/vnd.ms-excel',
          'image/jpeg',
          'image/png'
        ]
      })
    });
    res.status(200).json(jsonResponse);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Pencarian file lintas semua bucket
app.get('/api/search', async (req, res) => {
  try {
    const query = (req.query.q || '').trim().toLowerCase();
    if (!query) return res.json({ items: [], mode: 'search-all' });

    if (useBlob()) {
      const { list } = await getBlobSdk();
      const { blobs } = await list();
      const items = blobs
        .filter((b) => !b.pathname.endsWith('/.keep') && b.pathname !== '.keep')
        .filter((b) => b.pathname.toLowerCase().includes(query))
        .map((b) => {
          const idx = b.pathname.indexOf('/');
          const bucket = idx === -1 ? '' : b.pathname.slice(0, idx);
          const rel = idx === -1 ? b.pathname : b.pathname.slice(idx + 1);
          return {
            type: 'file',
            bucket,
            path: rel,
            name: path.basename(rel),
            size: b.size || 0,
            url: b.url,
            uploadedAt: b.uploadedAt
          };
        });
      return res.json({ items, mode: 'search-all' });
    }

    ensureLocalDefaults();
    const items = [];
    for (const d of fs.readdirSync(LOCAL_ROOT, { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      const files = scanLocalFiles(path.join(LOCAL_ROOT, d.name)).filter(
        (i) => i.type === 'file' && `${d.name}/${i.path}`.toLowerCase().includes(query)
      );
      for (const f of files) {
        items.push({
          ...f,
          bucket: d.name,
          name: path.basename(f.path),
          url: `/api/buckets/${encodeURIComponent(d.name)}/download?path=${encodeURIComponent(f.path)}`
        });
      }
    }
    res.json({ items, mode: 'search-all' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 1. Ambil daftar semua bucket beserta jumlah file & total ukuran
app.get('/api/buckets', async (req, res) => {
  try {
    if (useBlob()) {
      const { list } = await getBlobSdk();
      const { blobs } = await list();
      const map = new Map();
      for (const b of DEFAULT_BUCKETS) map.set(b, { name: b, count: 0, size: 0 });

      for (const blob of blobs) {
        const parts = blob.pathname.split('/');
        const bucket = parts[0];
        if (!bucket) continue;
        if (!map.has(bucket)) map.set(bucket, { name: bucket, count: 0, size: 0 });
        const item = map.get(bucket);
        if (!blob.pathname.endsWith('/.keep')) {
          item.count += 1;
          item.size += blob.size || 0;
        }
      }
      return res.json({ buckets: Array.from(map.values()) });
    }

    ensureLocalDefaults();
    const buckets = fs
      .readdirSync(LOCAL_ROOT, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => {
        const files = scanLocalFiles(path.join(LOCAL_ROOT, d.name)).filter(
          (i) => i.type === 'file'
        );
        const size = files.reduce((sum, f) => sum + f.size, 0);
        return { name: d.name, count: files.length, size };
      });

    res.json({ buckets });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 2. Buat bucket baru
app.post('/api/buckets', async (req, res) => {
  try {
    const name = sanitizeName(req.body.name);
    if (!name) return res.status(400).json({ error: 'Nama bucket tidak valid' });

    if (useBlob()) {
      const { put } = await getBlobSdk();
      await put(`${name}/.keep`, '', { access: 'public', allowOverwrite: true });
      return res.status(201).json({ name });
    }

    ensureLocalDefaults();
    const dir = path.join(LOCAL_ROOT, name);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    res.status(201).json({ name });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 3. Hapus bucket beserta isinya
app.delete('/api/buckets/:bucket', async (req, res) => {
  try {
    const bucket = sanitizeName(req.params.bucket);
    if (useBlob()) {
      const { list, del } = await getBlobSdk();
      const { blobs } = await list({ prefix: `${bucket}/` });
      if (blobs.length) await del(blobs.map((b) => b.url));
      return res.json({ deleted: bucket });
    }

    const dir = path.join(LOCAL_ROOT, bucket);
    if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
    res.json({ deleted: bucket });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 4. Tampilkan folder & file (termasuk total ukuran folder & pencarian ?q=...)
app.get('/api/buckets/:bucket/items', async (req, res) => {
  try {
    const bucket = sanitizeName(req.params.bucket);
    const prefix = normalizePrefix(req.query.prefix || '');
    const query = (req.query.q || '').trim().toLowerCase();

    let allItems = [];
    if (useBlob()) {
      const { list } = await getBlobSdk();
      const { blobs } = await list({ prefix: `${bucket}/` });
      const folderSet = new Set();

      for (const b of blobs) {
        const rel = b.pathname.slice(bucket.length + 1);
        const segments = rel.split('/');
        for (let i = 0; i < segments.length - 1; i++) {
          const fp = segments.slice(0, i + 1).join('/') + '/';
          if (!folderSet.has(fp)) {
            folderSet.add(fp);
            allItems.push({ type: 'folder', path: fp, size: 0 });
          }
        }
        if (!rel.endsWith('/.keep') && rel !== '.keep') {
          allItems.push({
            type: 'file',
            path: rel,
            size: b.size || 0,
            url: b.url,
            uploadedAt: b.uploadedAt
          });
        }
      }
    } else {
      ensureLocalDefaults();
      allItems = scanLocalFiles(path.join(LOCAL_ROOT, bucket)).map((item) =>
        item.type === 'file'
          ? {
              ...item,
              url: `/api/buckets/${encodeURIComponent(bucket)}/download?path=${encodeURIComponent(item.path)}`
            }
          : item
      );
    }

    if (query) {
      const matched = allItems
        .filter((i) => i.type === 'file' && i.path.toLowerCase().includes(query))
        .map((i) => ({ ...i, bucket, name: path.basename(i.path) }));
      return res.json({ items: matched, mode: 'search' });
    }

    const currentPrefix = prefix ? `${prefix}/` : '';
    const folders = [];
    const files = [];
    const seenFolders = new Set();

    for (const item of allItems) {
      if (!item.path.startsWith(currentPrefix)) continue;
      const rest = item.path.slice(currentPrefix.length);
      if (!rest) continue;

      if (item.type === 'folder') {
        const trimmed = rest.replace(/\/$/, '');
        if (trimmed && !trimmed.includes('/') && !seenFolders.has(trimmed)) {
          seenFolders.add(trimmed);
          const folderSize = allItems
            .filter((f) => f.type === 'file' && f.path.startsWith(item.path))
            .reduce((sum, f) => sum + (f.size || 0), 0);
          folders.push({ type: 'folder', name: trimmed, path: item.path, size: folderSize });
        }
      } else if (!rest.includes('/')) {
        files.push({ ...item, bucket, name: rest });
      }
    }

    res.json({
      items: [
        ...folders.sort((a, b) => a.name.localeCompare(b.name)),
        ...files.sort((a, b) => a.name.localeCompare(b.name))
      ],
      mode: 'browse'
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 5. Buat folder baru di dalam bucket
app.post('/api/buckets/:bucket/folders', async (req, res) => {
  try {
    const bucket = sanitizeName(req.params.bucket);
    const prefix = normalizePrefix(req.body.prefix || '');
    const folderName = sanitizeName(req.body.name || '');
    if (!folderName) return res.status(400).json({ error: 'Nama folder tidak valid' });

    const folderPath = prefix ? `${prefix}/${folderName}` : folderName;

    if (useBlob()) {
      const { put } = await getBlobSdk();
      await put(`${bucket}/${folderPath}/.keep`, '', {
        access: 'public',
        allowOverwrite: true
      });
      return res.status(201).json({ path: folderPath + '/' });
    }

    ensureLocalDefaults();
    fs.mkdirSync(path.join(LOCAL_ROOT, bucket, folderPath), { recursive: true });
    res.status(201).json({ path: folderPath + '/' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 6. Hapus folder beserta isinya
app.delete('/api/buckets/:bucket/folder', async (req, res) => {
  try {
    const bucket = sanitizeName(req.params.bucket);
    const folderPath = normalizePrefix(req.query.path || '');
    if (!folderPath) return res.status(400).json({ error: 'Path folder tidak valid' });

    if (useBlob()) {
      const { list, del } = await getBlobSdk();
      const { blobs } = await list({ prefix: `${bucket}/${folderPath}/` });
      if (blobs.length) await del(blobs.map((b) => b.url));
      return res.json({ deleted: folderPath });
    }

    const full = path.join(LOCAL_ROOT, bucket, folderPath);
    if (fs.existsSync(full)) fs.rmSync(full, { recursive: true, force: true });
    res.json({ deleted: folderPath });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 7. Unggah file lokal (PDF, DOCX, XLSX, JPG, dll.)
app.post('/api/buckets/:bucket/upload', upload.single('file'), async (req, res) => {
  try {
    const bucket = sanitizeName(req.params.bucket);
    const prefix = normalizePrefix(req.body.prefix || '');
    if (!req.file) return res.status(400).json({ error: 'File belum dipilih' });

    const safeFile = sanitizeName(req.file.originalname);
    const relPath = prefix ? `${prefix}/${safeFile}` : safeFile;

    if (useBlob()) {
      const { put } = await getBlobSdk();
      const blob = await put(`${bucket}/${relPath}`, req.file.buffer, {
        access: 'public',
        contentType: req.file.mimetype,
        allowOverwrite: true
      });
      return res.status(201).json({ name: safeFile, path: relPath, url: blob.url });
    }

    ensureLocalDefaults();
    const targetDir = path.join(LOCAL_ROOT, bucket, prefix);
    fs.mkdirSync(targetDir, { recursive: true });
    fs.writeFileSync(path.join(targetDir, safeFile), req.file.buffer);
    res.status(201).json({ name: safeFile, path: relPath });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 8. Unduh / lihat file lokal
app.get('/api/buckets/:bucket/download', (req, res) => {
  const bucket = sanitizeName(req.params.bucket);
  const rel = normalizePrefix(req.query.path || '');
  const full = path.join(LOCAL_ROOT, bucket, rel);
  if (!fs.existsSync(full)) return res.status(404).send('File tidak ditemukan');
  res.download(full);
});

// 9. Hapus file
app.delete('/api/buckets/:bucket/file', async (req, res) => {
  try {
    const bucket = sanitizeName(req.params.bucket);
    const rel = normalizePrefix(req.query.path || '');
    if (useBlob()) {
      const { list, del } = await getBlobSdk();
      const { blobs } = await list({ prefix: `${bucket}/${rel}` });
      const exact = blobs.find((b) => b.pathname === `${bucket}/${rel}`);
      if (exact) await del(exact.url);
      return res.json({ deleted: rel });
    }

    const full = path.join(LOCAL_ROOT, bucket, rel);
    if (fs.existsSync(full)) fs.unlinkSync(full);
    res.json({ deleted: rel });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Jalankan server hanya saat di komputer lokal
if (require.main === module) {
  const PORT = process.env.PORT || 3000;
  app.listen(PORT, () => {
    console.log(`Bucket Storage berjalan di http://localhost:${PORT}`);
  });
}

module.exports = app;
