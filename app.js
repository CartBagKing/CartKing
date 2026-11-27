'use strict';

const STORE_KEY = 'jxc_kai_dan_v2';
const SHEET_KEY = 'jxc_sheet_v2';
const OLD_KEY = 'jxc_kai_dan_v1';
const IMG_DB = 'jxc_images_v1';
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

let db = loadData();
let sheet = loadSheet();
let imageCache = new Map();
let toastTimer = null;
let pendingImageProductId = null;

/* ---------- 通用工具 ---------- */

function esc(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[ch]);
}

function money(value) {
  const n = Number(value);
  return (isFinite(n) ? n : 0).toFixed(2);
}

function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function formatTime(ts) {
  const d = new Date(ts || Date.now());
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2400);
}

function openModal(title, body, footer = '') {
  const wrap = document.createElement('div');
  wrap.className = 'modal-backdrop';
  wrap.innerHTML = `
    <div class="modal-card">
      <div class="modal-head"><h2>${esc(title)}</h2><button class="icon-btn" data-close aria-label="关闭">×</button></div>
      <div class="modal-body">${body}</div>
      ${footer ? `<div class="modal-foot">${footer}</div>` : ''}
    </div>`;
  $('#modalRoot').appendChild(wrap);
  wrap.addEventListener('click', event => {
    if (event.target === wrap || event.target.closest('[data-close]')) wrap.remove();
  });
  return wrap;
}

/* ---------- 本地数据 ---------- */

function loadData() {
  try {
    const raw = localStorage.getItem(STORE_KEY) || localStorage.getItem(OLD_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        products: Array.isArray(parsed.products) ? parsed.products : [],
        orders: Array.isArray(parsed.orders) ? parsed.orders : []
      };
    }
  } catch (err) {
    console.warn('读取本地数据失败', err);
  }
  return { products: [], orders: [] };
}

function saveData() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(db));
  } catch (err) {
    console.error(err);
    toast('保存失败：本地存储空间不足，请导出备份后清理图片');
  }
}

function blankSheet() {
  return {
    id: uid(),
    no: makeOrderNo(),
    date: todayStr(),
    customer: { name: '', address: '', recipient: '', phone: '' },
    qty: {},
    createdAt: Date.now()
  };
}

function loadSheet() {
  try {
    const raw = localStorage.getItem(SHEET_KEY);
    if (raw) {
      const s = JSON.parse(raw);
      return {
        id: s.id || uid(),
        no: s.no || makeOrderNo(),
        date: s.date || todayStr(),
        customer: Object.assign({ name: '', address: '', recipient: '', phone: '' }, s.customer || {}),
        qty: s.qty && typeof s.qty === 'object' ? s.qty : {},
        createdAt: s.createdAt || Date.now()
      };
    }
  } catch (err) {
    console.warn('读取清单失败', err);
  }
  return blankSheet();
}

function saveSheetState() {
  try {
    localStorage.setItem(SHEET_KEY, JSON.stringify(sheet));
  } catch (err) {
    console.error(err);
  }
}

function makeOrderNo() {
  const day = todayStr().replace(/-/g, '');
  const count = db.orders.filter(order => order.no && order.no.startsWith('QD' + day)).length;
  return `QD${day}-${String(count + 1).padStart(3, '0')}`;
}

function setQty(productId, qty) {
  const value = Math.max(0, Number(qty) || 0);
  if (value === 0) {
    delete sheet.qty[productId];
  } else {
    const old = sheet.qty[productId] || {};
    sheet.qty[productId] = { qty: value, type: old.type || '收货', remark: old.remark || '' };
  }
  saveSheetState();
}

function sheetItems() {
  return db.products
    .filter(product => sheet.qty[product.id] && Number(sheet.qty[product.id].qty) > 0)
    .map(product => {
      const info = sheet.qty[product.id];
      const qty = Number(info.qty);
      const price = Number(product.price) || 0;
      return {
        productId: product.id,
        name: product.name,
        model: product.model || '',
        spec: product.spec || '',
        unit: product.unit || '件',
        price,
        qty,
        type: info.type || '收货',
        remark: info.remark || '',
        lineTotal: price * qty
      };
    });
}

function currentOrder() {
  const items = sheetItems();
  return {
    id: sheet.id,
    no: sheet.no,
    date: sheet.date,
    customer: Object.assign({}, sheet.customer),
    items,
    total: items.reduce((sum, item) => sum + item.lineTotal, 0),
    createdAt: sheet.createdAt
  };
}

/* ---------- 图片存储（IndexedDB，localStorage 兜底） ---------- */

function idbOpen() {
  return new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) return reject(new Error('IndexedDB unavailable'));
    const request = indexedDB.open(IMG_DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore('images');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function idbPut(key, value) {
  return idbOpen().then(database => new Promise((resolve, reject) => {
    const tx = database.transaction('images', 'readwrite');
    tx.objectStore('images').put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  }));
}

function idbDelete(key) {
  return idbOpen().then(database => new Promise((resolve, reject) => {
    const tx = database.transaction('images', 'readwrite');
    tx.objectStore('images').delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  }));
}

async function loadImageCache() {
  try {
    const database = await idbOpen();
    await new Promise((resolve, reject) => {
      const tx = database.transaction('images', 'readonly');
      const request = tx.objectStore('images').openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (cursor) {
          imageCache.set(cursor.key, cursor.value);
          cursor.continue();
        } else resolve();
      };
      request.onerror = () => reject(request.error);
    });
  } catch (err) {
    console.warn('图片库读取失败', err);
  }
  Object.keys(localStorage)
    .filter(key => key.startsWith('img_'))
    .forEach(key => imageCache.set(key.slice(4), localStorage.getItem(key)));
}

async function storeImage(key, dataUrl) {
  imageCache.set(key, dataUrl);
  try {
    await idbPut(key, dataUrl);
  } catch (err) {
    try {
      localStorage.setItem('img_' + key, dataUrl);
    } catch (e) {
      toast('图片存储空间不足，请使用较小的图片');
    }
  }
}

async function removeImage(key) {
  imageCache.delete(key);
  try { await idbDelete(key); } catch (err) { console.warn(err); }
  localStorage.removeItem('img_' + key);
}

function readFileAsDataURL(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

function loadImageElement(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('图片读取失败'));
    img.src = src;
  });
}

async function compressImage(file) {
  const src = await readFileAsDataURL(file);
  const img = await loadImageElement(src);
  const max = 1200;
  const scale = Math.min(1, max / Math.max(img.naturalWidth || img.width, img.naturalHeight || img.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round((img.naturalWidth || img.width) * scale));
  canvas.height = Math.max(1, Math.round((img.naturalHeight || img.height) * scale));
  canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.72);
}

/* ---------- 主界面：产品数量 ---------- */

function renderHome() {
  const keyword = ($('#homeSearch').value || '').trim().toLowerCase();
  const products = db.products
    .filter(product => [product.name, product.model, product.spec].some(value => String(value || '').toLowerCase().includes(keyword)))
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

  $('#homeProducts').innerHTML = products.length
    ? products.map(product => {
      const info = sheet.qty[product.id] || {};
      const qty = Number(info.qty) || 0;
      const image = imageCache.get(product.id);
      return `
        <div class="product-row ${qty > 0 ? 'selected' : ''}" data-pid="${product.id}">
          <div class="pr-info">
            <div class="p-name">${esc(product.name)}</div>
            <div class="p-meta">型号：${esc(product.model || '—')}</div>
            <div class="p-spec">规格：${esc(product.spec || '—')}
              <button class="img-btn" data-img="${product.id}" aria-label="查看产品图片">${image ? `<img src="${esc(image)}" alt="">` : '图片'}</button>
            </div>
            <div class="p-price">单价 ¥${money(product.price)}</div>
          </div>
          <div class="pr-qty">
            <div class="stepper">
              <button data-step="-1" aria-label="减少">−</button>
              <input type="number" min="0" step="1" value="${qty}" data-qty aria-label="数量">
              <button data-step="1" aria-label="增加">＋</button>
            </div>
            <div class="line-total">¥${money(qty * (Number(product.price) || 0))}</div>
            <button class="link-btn" data-clear-p="${product.id}">移除</button>
          </div>
        </div>`;
    }).join('')
    : '<div class="empty">暂无产品，请到“产品库”新增或批量导入</div>';
  updateHomeBadge();
}

function updateHomeBadge() {
  const count = sheetItems().length;
  $('#homeCount').textContent = count;
  $('#selectedCount').textContent = count;
}

/* ---------- 清单 ---------- */

function renderSheet() {
  $('#sheetNo').textContent = sheet.no;
  $('#custName').value = sheet.customer.name;
  $('#custAddress').value = sheet.customer.address;
  $('#custRecipient').value = sheet.customer.recipient;
  $('#custPhone').value = sheet.customer.phone;

  const items = sheetItems();
  $('#sheetItems').innerHTML = items.length
    ? items.map(item => `
      <div class="sheet-item" data-pid="${item.productId}">
        <div class="si-head"><span class="si-name">${esc(item.name)}</span><span class="badge">${esc(item.type)}</span></div>
        <div class="si-meta">型号 ${esc(item.model || '—')} · 规格 ${esc(item.spec || '—')}</div>
        <div class="si-line">
          <span>${item.qty}${esc(item.unit)} × ¥${money(item.price)}</span>
          <strong class="line-total">¥${money(item.lineTotal)}</strong>
        </div>
        <div class="si-edit">
          <label><span>类型</span>
            <select data-type="${item.productId}">
              ${['收货', '退货', '换货'].map(type => `<option value="${type}" ${item.type === type ? 'selected' : ''}>${type}</option>`).join('')}
            </select>
          </label>
          <label class="grow"><span>备注</span>
            <input type="text" data-remark="${item.productId}" value="${esc(item.remark)}" placeholder="可输入文字">
          </label>
        </div>
      </div>`).join('')
    : '<div class="empty">在主界面把产品数量加大于 0，这里会自动生成清单</div>';
  updateSheetTotals();
}

function updateSheetTotals() {
  const items = sheetItems();
  $('#sheetQty').textContent = items.reduce((sum, item) => sum + item.qty, 0);
  $('#sheetTotal').textContent = '¥' + money(items.reduce((sum, item) => sum + item.lineTotal, 0));
}

function saveSheet() {
  const items = sheetItems();
  if (!items.length) return toast('清单还没有产品');
  const existingIndex = db.orders.findIndex(order => order.id === sheet.id);
  const order = Object.assign(currentOrder(), {
    items: items.map(item => {
      const copy = Object.assign({}, item);
      delete copy.lineTotal;
      return copy;
    }),
    createdAt: existingIndex >= 0 ? db.orders[existingIndex].createdAt : Date.now(),
    updatedAt: Date.now()
  });
  if (existingIndex >= 0) db.orders[existingIndex] = order;
  else db.orders.push(order);
  saveData();
  renderAll();
  toast('清单已保存：' + order.no);
}

/* ---------- 清单导出：文本与图片 ---------- */

function buildSheetText(order) {
  const lines = [
    '订货清单 ' + order.no,
    '日期：' + order.date,
    '客户名称：' + (order.customer.name || '—'),
    '收货地址：' + (order.customer.address || '—'),
    '收货人：' + (order.customer.recipient || '—'),
    '联系方式：' + (order.customer.phone || '—'),
    '------------------------'
  ];
  order.items.forEach((item, index) => {
    lines.push(`${index + 1}. ${item.name}`);
    lines.push(`   型号：${item.model || '—'}  规格：${item.spec || '—'}`);
    lines.push(`   数量：${item.qty}${item.unit || ''}  单价：¥${money(item.price)}  金额：¥${money(item.price * item.qty)}  类型：${item.type || '收货'}`);
    if (item.remark) lines.push('   备注：' + item.remark);
  });
  lines.push('------------------------');
  lines.push('总金额：¥' + money(order.total));
  return lines.join('\n');
}

function openTextModal(text) {
  const modal = openModal('清单文本', `
    <textarea id="sheetText" rows="14" readonly style="font-size:13px">${esc(text)}</textarea>
    <p class="hint">可直接复制发给厂家，或使用“分享文本”按钮。</p>`,
    `<button class="btn ghost" data-close>关闭</button><button class="btn primary" id="copyText">复制文本</button>`);
  $('#copyText', modal).addEventListener('click', async () => {
    const area = $('#sheetText', modal);
    try {
      await navigator.clipboard.writeText(area.value);
      toast('文本已复制');
    } catch (err) {
      area.removeAttribute('readonly');
      area.select();
      document.execCommand('copy');
      area.setAttribute('readonly', '');
      toast('文本已复制');
    }
  });
}

function wrapText(ctx, text, maxWidth) {
  const result = [];
  String(text || '').split('\n').forEach(paragraph => {
    let line = '';
    for (const char of paragraph) {
      if (ctx.measureText(line + char).width > maxWidth && line) {
        result.push(line);
        line = char;
      } else {
        line += char;
      }
    }
    result.push(line);
  });
  return result;
}

function drawSheetCanvas(order) {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  const width = 1000;
  const padding = 40;
  const maxWidth = width - padding * 2;
  const blocks = [];
  const push = (text, size, bold, color, gap) => blocks.push({
    text: String(text || ''),
    font: `${bold ? 'bold ' : ''}${size}px -apple-system,"PingFang SC","Microsoft YaHei",sans-serif`,
    color: color || '#111',
    size,
    gap: gap == null ? 8 : gap
  });

  push('订货清单', 40, true, '#111', 14);
  push(`单号：${order.no}    日期：${order.date}`, 22, false, '#555');
  push(`客户名称：${order.customer.name || '—'}`, 24, true);
  push(`收货地址：${order.customer.address || '—'}`, 22, false, '#555');
  push(`收货人：${order.customer.recipient || '—'}    联系方式：${order.customer.phone || '—'}`, 22, false, '#555');
  push('────────────────────────────', 20, false, '#aaa', 10);

  order.items.forEach((item, index) => {
    push(`${index + 1}. ${item.name}`, 26, true);
    push(`型号：${item.model || '—'}    规格：${item.spec || '—'}`, 22, false, '#555');
    push(`数量：${item.qty}${item.unit || ''}    单价：¥${money(item.price)}    金额：¥${money(item.price * item.qty)}    类型：${item.type || '收货'}`, 24);
    if (item.remark) push(`备注：${item.remark}`, 22, false, '#555');
    push('·', 16, false, '#ccc', 2);
  });

  push('────────────────────────────', 20, false, '#aaa', 10);
  push(`总金额：¥${money(order.total)}`, 34, true, '#dc2626', 10);

  let height = padding * 2;
  blocks.forEach(block => {
    ctx.font = block.font;
    block.lines = wrapText(ctx, block.text, maxWidth);
    if (!block.lines.length) block.lines = [''];
    height += block.lines.length * block.size * 1.45 + block.gap;
  });

  canvas.width = width;
  canvas.height = Math.ceil(height);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, canvas.height);
  let y = padding;
  blocks.forEach(block => {
    ctx.font = block.font;
    ctx.fillStyle = block.color;
    block.lines.forEach(line => {
      y += block.size * 1.2;
      ctx.fillText(line, padding, y);
    });
    y += block.gap;
  });
  return canvas;
}

function canvasToBlob(canvas) {
  return new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
}

async function downloadSheetImage(order) {
  const canvas = drawSheetCanvas(order);
  const blob = await canvasToBlob(canvas);
  if (!blob) return toast('图片生成失败');
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${order.no}.png`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  toast('清单图片已生成');
}

async function shareSheetImage(order) {
  if (!navigator.canShare) return toast('当前设备不支持分享图片');
  const blob = await canvasToBlob(drawSheetCanvas(order));
  const file = new File([blob], `${order.no}.png`, { type: 'image/png' });
  if (!navigator.canShare({ files: [file] })) return toast('当前设备不支持分享图片');
  try {
    await navigator.share({ files: [file], title: '订货清单 ' + order.no });
  } catch (err) {
    if (err && err.name !== 'AbortError') toast('分享失败');
  }
}

async function shareSheetText(order) {
  if (!navigator.share) return toast('当前设备不支持分享文本');
  try {
    await navigator.share({ title: '订货清单 ' + order.no, text: buildSheetText(order) });
  } catch (err) {
    if (err && err.name !== 'AbortError') toast('分享失败');
  }
}

/* ---------- 产品库 ---------- */

function renderProducts() {
  const keyword = ($('#productSearch').value || '').trim().toLowerCase();
  const list = db.products
    .filter(product => [product.name, product.model, product.spec].some(value => String(value || '').toLowerCase().includes(keyword)))
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

  $('#productCount').textContent = db.products.length;
  $('#productList').innerHTML = list.length
    ? list.map(product => {
      const image = imageCache.get(product.id);
      return `
        <div class="list-item" data-pid="${product.id}">
          <div class="item-head">
            ${image ? `<img class="lib-thumb" src="${esc(image)}" alt="">` : ''}
            <div class="grow">
              <div class="item-title">${esc(product.name)}</div>
              <div class="item-sub">型号 ${esc(product.model || '—')} · 规格 ${esc(product.spec || '—')}</div>
            </div>
            <div class="item-right"><div class="price">¥${money(product.price)}</div></div>
          </div>
          <div class="item-actions">
            <button data-edit="${product.id}">编辑</button>
            <button data-img="${product.id}">图片</button>
            <button data-del="${product.id}">删除</button>
          </div>
        </div>`;
    }).join('')
    : '<div class="empty">暂无产品，点击“新增”或“批量导入产品”</div>';
}

function openProductForm(id) {
  const product = id ? db.products.find(item => item.id === id) : null;
  const modal = openModal(product ? '编辑产品' : '新增产品', `
    <label class="field"><span>产品名称 *</span><input id="fName" type="text" value="${esc(product ? product.name : '')}" placeholder="例如：轴承"></label>
    <label class="field"><span>型号</span><input id="fModel" type="text" value="${esc(product ? product.model : '')}" placeholder="例如：6205-2RS"></label>
    <label class="field"><span>规格</span><input id="fSpec" type="text" value="${esc(product ? product.spec : '')}" placeholder="例如：25×52×15"></label>
    <label class="field"><span>单价（元）*</span><input id="fPrice" type="number" min="0" step="0.01" value="${product ? product.price : 0}"></label>
    <div class="field-row">
      <label class="field"><span>库存（可选）</span><input id="fStock" type="number" min="0" step="1" value="${product ? product.stock || 0 : 0}"></label>
      <label class="field"><span>单位</span><input id="fUnit" type="text" value="${esc(product ? product.unit || '件' : '件')}"></label>
    </div>`,
    `<button class="btn ghost" data-close>取消</button><button class="btn primary" id="saveProduct">保存</button>`);

  $('#saveProduct', modal).addEventListener('click', () => {
    const name = $('#fName', modal).value.trim();
    if (!name) return toast('请输入产品名称');
    const price = Number($('#fPrice', modal).value);
    if (!isFinite(price) || price < 0) return toast('单价必须是非负数字');
    const stock = Number($('#fStock', modal).value);
    if (!isFinite(stock) || stock < 0 || !Number.isInteger(stock)) return toast('库存必须是非负整数');
    const fields = {
      name,
      model: $('#fModel', modal).value.trim(),
      spec: $('#fSpec', modal).value.trim(),
      price,
      stock,
      unit: $('#fUnit', modal).value.trim() || '件'
    };
    if (product) Object.assign(product, fields);
    else db.products.push(Object.assign({ id: uid(), createdAt: Date.now() }, fields));
    saveData();
    modal.remove();
    renderAll();
    toast('产品已保存');
  });
}

function parseBulkText(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n').map(line => line.trim()).filter(Boolean);
  if (!lines.length) return [];
  const start = /名称|型号|规格|单价|产品/.test(lines[0]) ? 1 : 0;
  return lines.slice(start).map(line => {
    const cells = line.includes('\t') ? line.split('\t') : line.split(',');
    const name = (cells[0] || '').trim();
    const price = Number(String(cells[3] || '0').replace(/[¥￥,\s]/g, ''));
    if (!name || !isFinite(price) || price < 0) return null;
    return {
      id: uid(),
      name,
      model: (cells[1] || '').trim(),
      spec: (cells[2] || '').trim(),
      price,
      stock: Number(cells[4]) || 0,
      unit: (cells[5] || '件').trim() || '件',
      createdAt: Date.now()
    };
  }).filter(Boolean);
}

function openBulkImport() {
  const modal = openModal('批量导入产品', `
    <p class="hint">每行一个产品，列顺序：名称、型号、规格、单价、库存、单位。支持从 Excel 复制粘贴（制表符）或 CSV 文件。首行表头会自动跳过。</p>
    <textarea id="bulkText" rows="8" placeholder="轴承,6205-2RS,25x52x15,12.5,100,件"></textarea>
    <button class="btn ghost block" id="bulkFileBtn" style="margin-top:10px">选择 CSV / TXT 文件</button>
    <input id="bulkFile" type="file" accept=".csv,.txt" hidden>`,
    `<button class="btn ghost" data-close>取消</button><button class="btn primary" id="doImport">导入</button>`);

  $('#bulkFileBtn', modal).addEventListener('click', () => $('#bulkFile', modal).click());
  $('#bulkFile', modal).addEventListener('change', event => {
    const file = event.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => { $('#bulkText', modal).value = reader.result; };
    reader.readAsText(file, 'UTF-8');
  });
  $('#doImport', modal).addEventListener('click', () => {
    const products = parseBulkText($('#bulkText', modal).value);
    if (!products.length) return toast('没有识别到有效产品');
    const exists = new Set(db.products.map(p => `${p.name}|${p.model}|${p.spec}`));
    let added = 0;
    products.forEach(product => {
      const key = `${product.name}|${product.model}|${product.spec}`;
      if (exists.has(key)) return;
      exists.add(key);
      db.products.push(product);
      added++;
    });
    saveData();
    modal.remove();
    renderAll();
    toast(`成功导入 ${added} 个产品，跳过 ${products.length - added} 个重复项`);
  });
}

function downloadTemplate() {
  const csv = '\ufeff名称,型号,规格,单价,库存,单位\n示例轴承,6205-2RS,25x52x15,12.5,100,件\n';
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = '产品导入模板.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast('模板已下载');
}

function openImageViewer(productId) {
  const product = db.products.find(item => item.id === productId);
  if (!product) return;
  const image = imageCache.get(productId);
  const modal = openModal(product.name + ' · 图片', `
    <div class="viewer">${image ? `<img src="${esc(image)}" alt="${esc(product.name)}">` : '<div class="empty">该产品还没有图片</div>'}</div>`,
    `<button class="btn ghost" id="removeImage">删除</button><button class="btn primary" id="uploadImage">上传图片</button>`);
  $('#uploadImage', modal).addEventListener('click', () => {
    pendingImageProductId = productId;
    $('#imageInput').click();
  });
  $('#removeImage', modal).addEventListener('click', async () => {
    await removeImage(productId);
    modal.remove();
    renderAll();
    toast('图片已删除');
  });
}

/* ---------- 历史清单 ---------- */

function renderRecords() {
  const orders = db.orders.slice().sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0));
  $('#recordList').innerHTML = orders.length
    ? orders.map(order => `
      <div class="list-item" data-order="${order.id}">
        <div class="item-head">
          <div>
            <div class="item-title">${esc(order.no)}</div>
            <div class="item-sub">${esc(order.date)} · ${esc((order.customer && order.customer.name) || '未填写客户')} · ${order.items.length} 种产品</div>
          </div>
          <div class="item-right"><div class="price">¥${money(order.total)}</div></div>
        </div>
      </div>`).join('')
    : '<div class="empty">还没有保存的清单</div>';
}

function openRecord(orderId) {
  const order = db.orders.find(item => item.id === orderId);
  if (!order) return;
  const customer = order.customer || {};
  const modal = openModal('清单 ' + order.no, `
    <div class="detail-row"><span>日期</span><span>${esc(order.date)}</span></div>
    <div class="detail-row"><span>客户名称</span><span>${esc(customer.name || '—')}</span></div>
    <div class="detail-row"><span>收货地址</span><span>${esc(customer.address || '—')}</span></div>
    <div class="detail-row"><span>收货人</span><span>${esc(customer.recipient || '—')}</span></div>
    <div class="detail-row"><span>联系方式</span><span>${esc(customer.phone || '—')}</span></div>
    <div style="border-top:1px solid var(--line);margin:8px 0"></div>
    ${order.items.map(item => `
      <div class="detail-line">
        <div class="item-title">${esc(item.name)} <span class="badge">${esc(item.type || '收货')}</span></div>
        <div class="item-sub">型号 ${esc(item.model || '—')} · 规格 ${esc(item.spec || '—')}</div>
        <div class="detail-row"><span>${item.qty}${esc(item.unit || '')} × ¥${money(item.price)}</span><span class="price">¥${money(item.price * item.qty)}</span></div>
        ${item.remark ? `<div class="item-sub">备注：${esc(item.remark)}</div>` : ''}
      </div>`).join('')}
    <div class="detail-row"><span>总金额</span><span class="price">¥${money(order.total)}</span></div>`,
    `<button class="btn ghost" data-close>关闭</button><button class="btn ghost" id="recordText">文本</button><button class="btn primary" id="recordImage">图片</button><button class="btn danger" id="recordDelete">删除</button>`);

  $('#recordText', modal).addEventListener('click', () => openTextModal(buildSheetText(order)));
  $('#recordImage', modal).addEventListener('click', () => downloadSheetImage(order));
  $('#recordDelete', modal).addEventListener('click', () => {
    if (!confirm('确定删除这条清单？')) return;
    db.orders = db.orders.filter(item => item.id !== order.id);
    saveData();
    modal.remove();
    renderAll();
    toast('清单已删除');
  });
}

/* ---------- 我的：统计与备份 ---------- */

function renderStats() {
  $('#statProducts').textContent = db.products.length;
  $('#statRecords').textContent = db.orders.length;
  $('#statToday').textContent = db.orders.filter(order => (order.date || '') === todayStr()).length;
  $('#statAmount').textContent = '¥' + money(db.orders.reduce((sum, order) => sum + (Number(order.total) || 0), 0));
}

function exportData() {
  const payload = Object.assign({}, db, { images: Object.fromEntries(imageCache) });
  const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `进销存备份_${todayStr()}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast('备份文件已导出');
}

function importData(file) {
  const reader = new FileReader();
  reader.onload = async () => {
    try {
      const parsed = JSON.parse(reader.result);
      if (!parsed || !Array.isArray(parsed.products) || !Array.isArray(parsed.orders)) throw new Error('bad format');
      if (!confirm('导入将覆盖当前全部数据，确定继续？')) return;
      db = { products: parsed.products, orders: parsed.orders };
      const images = parsed.images || {};
      await Promise.all(Object.keys(images).map(key => storeImage(key, images[key])));
      saveData();
      saveSheetState();
      renderAll();
      toast('数据导入成功');
    } catch (err) {
      toast('导入失败：不是有效的备份文件');
    }
  };
  reader.readAsText(file);
}

/* ---------- 事件与初始化 ---------- */

function renderAll() {
  renderHome();
  renderSheet();
  renderProducts();
  renderRecords();
  renderStats();
}

function switchTab(tab) {
  $$('.tab').forEach(button => button.classList.toggle('active', button.dataset.tab === tab));
  $$('.page').forEach(page => page.classList.remove('active'));
  $('#tab-' + tab).classList.add('active');
  const titles = {
    home: ['产品', '点加减号填数量，自动汇总清单'],
    sheet: ['清单', '客户信息 / 明细 / 总金额'],
    products: ['产品库', '新增、编辑、批量导入与图片'],
    records: ['记录', '已保存的清单'],
    me: ['我的', '统计与数据管理']
  };
  $('#pageTitle').textContent = titles[tab][0];
  $('#pageSubtitle').textContent = titles[tab][1];
  const refresh = { home: renderHome, sheet: renderSheet, products: renderProducts, records: renderRecords, me: renderStats };
  if (refresh[tab]) refresh[tab]();
  window.scrollTo(0, 0);
}

function bindEvents() {
  $$('.tab').forEach(button => button.addEventListener('click', () => switchTab(button.dataset.tab)));
  $('#homeSearch').addEventListener('input', renderHome);
  $('#productSearch').addEventListener('input', renderProducts);

  $('#homeProducts').addEventListener('click', event => {
    const imageButton = event.target.closest('[data-img]');
    if (imageButton) return openImageViewer(imageButton.dataset.img);
    const stepButton = event.target.closest('[data-step]');
    if (stepButton) {
      const row = stepButton.closest('[data-pid]');
      const product = db.products.find(item => item.id === row.dataset.pid);
      if (!product) return;
      const current = Number((sheet.qty[product.id] || {}).qty) || 0;
      setQty(product.id, current + Number(stepButton.dataset.step));
      renderHome();
      return;
    }
    const clearButton = event.target.closest('[data-clear-p]');
    if (clearButton) {
      setQty(clearButton.dataset.clearP, 0);
      renderHome();
    }
  });

  $('#homeProducts').addEventListener('input', event => {
    const input = event.target.closest('[data-qty]');
    if (!input) return;
    const row = input.closest('[data-pid]');
    const product = db.products.find(item => item.id === row.dataset.pid);
    const value = Number(input.value);
    if (!product || !Number.isInteger(value) || value < 0) return;
    setQty(product.id, value);
    const line = $('.line-total', row);
    if (line) line.textContent = '¥' + money(value * (Number(product.price) || 0));
    row.classList.toggle('selected', value > 0);
    updateHomeBadge();
  });

  $('#newSheet').addEventListener('click', () => {
    if (!confirm('清空当前所有数量和收货信息，开始一张新清单？')) return;
    sheet = blankSheet();
    saveSheetState();
    renderAll();
    toast('已新建清单：' + sheet.no);
  });
  $('#goSheet').addEventListener('click', () => switchTab('sheet'));
  $('#addHomeProduct').addEventListener('click', () => openProductForm(null));
  $('#addProduct').addEventListener('click', () => openProductForm(null));

  ['custName', 'custAddress', 'custRecipient', 'custPhone'].forEach(id => {
    $('#' + id).addEventListener('input', event => {
      const field = { custName: 'name', custAddress: 'address', custRecipient: 'recipient', custPhone: 'phone' }[id];
      sheet.customer[field] = event.target.value;
      saveSheetState();
    });
  });

  $('#sheetItems').addEventListener('input', event => {
    const input = event.target.closest('[data-remark]');
    if (!input) return;
    const info = sheet.qty[input.dataset.remark];
    if (info) {
      info.remark = input.value;
      saveSheetState();
    }
  });
  $('#sheetItems').addEventListener('change', event => {
    const select = event.target.closest('[data-type]');
    if (!select) return;
    const info = sheet.qty[select.dataset.type];
    if (info) {
      info.type = select.value;
      saveSheetState();
      const badge = $('.badge', select.closest('.sheet-item'));
      if (badge) badge.textContent = select.value;
    }
  });

  $('#saveSheet').addEventListener('click', saveSheet);
  $('#makeImage').addEventListener('click', () => downloadSheetImage(currentOrder()));
  $('#makeText').addEventListener('click', () => openTextModal(buildSheetText(currentOrder())));
  $('#shareImage').addEventListener('click', () => shareSheetImage(currentOrder()));
  $('#shareText').addEventListener('click', () => shareSheetText(currentOrder()));

  $('#productList').addEventListener('click', event => {
    const edit = event.target.closest('[data-edit]');
    const image = event.target.closest('[data-img]');
    const remove = event.target.closest('[data-del]');
    if (edit) return openProductForm(edit.dataset.edit);
    if (image) return openImageViewer(image.dataset.img);
    if (remove) {
      const product = db.products.find(item => item.id === remove.dataset.del);
      if (!product || !confirm(`确定删除产品「${product.name}」？已保存的清单不受影响。`)) return;
      db.products = db.products.filter(item => item.id !== product.id);
      delete sheet.qty[product.id];
      saveData();
      saveSheetState();
      removeImage(product.id);
      renderAll();
      toast('产品已删除');
    }
  });

  $('#bulkImport').addEventListener('click', openBulkImport);
  $('#downloadTemplate').addEventListener('click', downloadTemplate);

  $('#recordList').addEventListener('click', event => {
    const item = event.target.closest('[data-order]');
    if (item) openRecord(item.dataset.order);
  });

  $('#imageInput').addEventListener('change', async event => {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file || !pendingImageProductId) return;
    try {
      const dataUrl = await compressImage(file);
      await storeImage(pendingImageProductId, dataUrl);
      $$('.modal-backdrop').forEach(modal => modal.remove());
      renderAll();
      toast('图片已保存到本机');
    } catch (err) {
      toast('图片处理失败，请换一张图片');
    }
  });

  $('#exportData').addEventListener('click', exportData);
  $('#importData').addEventListener('click', () => $('#importFile').click());
  $('#importFile').addEventListener('change', event => {
    const file = event.target.files[0];
    if (file) importData(file);
    event.target.value = '';
  });
  $('#clearData').addEventListener('click', async () => {
    if (!confirm('确定清空全部产品、清单和图片？此操作不可恢复。')) return;
    if (!confirm('再次确认：真的要清空所有数据吗？')) return;
    db = { products: [], orders: [] };
    sheet = blankSheet();
    imageCache.clear();
    Object.keys(localStorage).filter(key => key.startsWith('img_')).forEach(key => localStorage.removeItem(key));
    try {
      const database = await idbOpen();
      const tx = database.transaction('images', 'readwrite');
      tx.objectStore('images').clear();
    } catch (err) {
      console.warn(err);
    }
    saveData();
    saveSheetState();
    renderAll();
    toast('数据已清空');
  });
}

async function init() {
  $('#todayLabel').textContent = todayStr();
  bindEvents();
  await loadImageCache();
  renderAll();
  if (!navigator.share) $$('.share-btn').forEach(button => { button.style.display = 'none'; });
  if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    navigator.serviceWorker.register('./sw.js').catch(err => console.warn('离线缓存注册失败', err));
  }
}

init();
