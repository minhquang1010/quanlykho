require('dotenv').config();
// Fix SRV lookup trên Windows (local DNS không support SRV)
require('dns').setServers(['8.8.8.8', '1.1.1.1']);
const express = require('express');
const { MongoClient } = require('mongodb');
const { randomUUID } = require('crypto');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const MONGODB_URI = process.env.MONGODB_URI;

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

let db;

async function connectDB() {
  const client = new MongoClient(MONGODB_URI);
  await client.connect();
  db = client.db('inventory');
  console.log('✅ Kết nối MongoDB thành công');
}

const col = name => db.collection(name);
const noId = { projection: { _id: 0 } };

// Reset (chỉ dùng khi test)
app.post('/__reset', async (req, res) => {
  await col('products').deleteMany({});
  await col('transactions').deleteMany({});
  res.json({ ok: true });
});

// --- Products ---

app.get('/api/products', async (req, res) => {
  try {
    const products = await col('products').find({}, noId).sort({ createdAt: 1 }).toArray();
    res.json(products);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/products', async (req, res) => {
  try {
    const { name, unit, expiryDate } = req.body;
    if (!name || !unit) return res.status(400).json({ error: 'Thiếu tên hoặc đơn vị' });

    const dup = await col('products').findOne({ name: { $regex: new RegExp(`^${name.trim()}$`, 'i') } });
    if (dup) return res.status(400).json({ error: 'Tên sản phẩm đã tồn tại' });

    const product = { id: randomUUID(), name: name.trim(), unit, stock: 0, expiryDate: expiryDate || null, createdAt: new Date().toISOString() };
    await col('products').insertOne(product);
    const { _id, ...result } = product;
    res.json(result);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put('/api/products/:id', async (req, res) => {
  try {
    const { name, unit, expiryDate } = req.body;
    if (!name || !unit) return res.status(400).json({ error: 'Thiếu tên hoặc đơn vị' });

    const dup = await col('products').findOne({
      name: { $regex: new RegExp(`^${name.trim()}$`, 'i') },
      id: { $ne: req.params.id }
    });
    if (dup) return res.status(400).json({ error: 'Tên sản phẩm đã tồn tại' });

    const updated = await col('products').findOneAndUpdate(
      { id: req.params.id },
      { $set: { name: name.trim(), unit, expiryDate: expiryDate || null } },
      { returnDocument: 'after', projection: { _id: 0 } }
    );
    if (!updated) return res.status(404).json({ error: 'Không tìm thấy sản phẩm' });
    res.json(updated);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/products/:id', async (req, res) => {
  try {
    const hasTxn = await col('transactions').findOne({ productId: req.params.id });
    if (hasTxn) return res.status(400).json({ error: 'Không thể xoá sản phẩm đã có lịch sử giao dịch' });

    const result = await col('products').deleteOne({ id: req.params.id });
    if (result.deletedCount === 0) return res.status(404).json({ error: 'Không tìm thấy sản phẩm' });
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// --- Transactions ---

app.get('/api/transactions', async (req, res) => {
  try {
    const list = await col('transactions').find({}, noId).sort({ timestamp: -1 }).toArray();
    res.json(list);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/transactions', async (req, res) => {
  try {
    const { type, productId, quantity, note, timestamp } = req.body;
    if (!type || !productId || quantity == null) return res.status(400).json({ error: 'Thiếu thông tin giao dịch' });
    if (!['import', 'export'].includes(type)) return res.status(400).json({ error: 'Loại giao dịch không hợp lệ' });

    const qty = parseInt(quantity);
    if (isNaN(qty) || qty <= 0) return res.status(400).json({ error: 'Số lượng phải là số nguyên dương' });

    const product = await col('products').findOne({ id: productId }, noId);
    if (!product) return res.status(404).json({ error: 'Sản phẩm không tồn tại' });

    if (type === 'export' && product.stock < qty) {
      return res.status(400).json({ error: `Tồn kho không đủ. Hiện còn ${product.stock} ${product.unit}` });
    }

    const newStock = type === 'import' ? product.stock + qty : product.stock - qty;
    await col('products').updateOne({ id: productId }, { $set: { stock: newStock } });

    const txn = {
      id: randomUUID(), type, productId,
      productName: product.name, unit: product.unit,
      quantity: qty, stockAfter: newStock,
      note: (note || '').trim(),
      timestamp: (timestamp && !isNaN(new Date(timestamp))) ? new Date(timestamp).toISOString() : new Date().toISOString()
    };
    await col('transactions').insertOne(txn);
    const { _id, ...result } = txn;
    res.json(result);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Start
connectDB().then(() => {
  app.listen(PORT, () => console.log(`\n🚀 Server chạy tại http://localhost:${PORT}\n`));
}).catch(err => {
  console.error('❌ Không kết nối được MongoDB:', err.message);
  process.exit(1);
});
