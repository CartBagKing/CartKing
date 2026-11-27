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

function defaultBoards() {
  const sub = { id: uid(), name: '未分类' };
  return [{ id: uid(), name: '默认板块', children: [sub] }];
}

function typeFactor(type) {
  if (type === '退货') return -1;
  if (type === '换货') return 0;
  return 1;
}

function itemValues(item) {
  const qty = Number(item.qty) || 0;
  const price = Number(item.price) || 0;
  const original = Number(item.originalPrice != null ? item.originalPrice : price) || 0;
  const type = item.type || '收货';
  const factor = typeFactor(type);
  return {
    qty,
    price,
    original,
    type,
    factor,
    lineTotal: Math.round(price * qty * factor * 100) / 100,
    originalTotal: original * qty,
    savings: Math.max(0, Math.round((original - price) * qty * 100) / 100)
  };
}

function recalcOrder(order) {
  const values = (order.items || []).map(itemValues);
  order.originalTotal = Math.round(values.reduce((sum, value) => sum + value.originalTotal, 0) * 100) / 100;
  order.savingsTotal = Math.round(values.reduce((sum, value) => sum + value.savings, 0) * 100) / 100;
  order.total = Math.round(values.reduce((sum, value) => sum + value.lineTotal, 0) * 100) / 100;
  order.discountAmount = Number(order.discountAmount) || 0;
  order.payable = Math.round((order.total - order.discountAmount) * 100) / 100;
  return order;
}

function normalizeData(parsed) {
  const data = parsed && typeof parsed === 'object' ? parsed : {};
  const products = Array.isArray(data.products) ? data.products : [];
  let boards = Array.isArray(data.boards) && data.boards.length ? data.boards : defaultBoards();
  boards.forEach(board => {
    if (!Array.isArray(board.children)) board.children = [];
    if (!board.children.length) board.children.push({ id: uid(), name: '默认子板块' });
  });
  const fallback = boards[0].children[0].id;
  products.forEach(product => {
    if (!product.boardId || !findSubBoard(product.boardId, boards)) product.boardId = fallback;
  });
  const settings = Object.assign({ discount: { enabled: false, percent: 85, boardIds: [] } }, data.settings || {});
  settings.discount = Object.assign({ enabled: false, percent: 85, boardIds: [] }, settings.discount || {});
  if (!Array.isArray(settings.discount.boardIds)) settings.discount.boardIds = [];
  const orders = Array.isArray(data.orders) ? data.orders : [];
  orders.forEach(order => {
    order.paid = !!order.paid;
    order.signature = order.signature || '';
    (order.items || []).forEach(item => {
      if (!item.type) item.type = '收货';
      item.originalPrice = item.originalPrice != null ? item.originalPrice : Number(item.price) || 0;
      item.lineTotal = Math.round((Number(item.price) || 0) * (Number(item.qty) || 0) * typeFactor(item.type) * 100) / 100;
      item.originalTotal = item.originalPrice * (Number(item.qty) || 0);
      item.savings = Math.max(0, Math.round((item.originalPrice - (Number(item.price) || 0)) * (Number(item.qty) || 0) * 100) / 100);
    });
    recalcOrder(order);
  });
  return { products, orders, boards, settings };
}

function loadData() {
  try {
    const raw = localStorage.getItem(STORE_KEY) || localStorage.getItem(OLD_KEY);
    if (raw) return normalizeData(JSON.parse(raw));
  } catch (err) {
    console.warn('读取本地数据失败', err);
  }
  return normalizeData({});
}

function findSubBoard(id, boards = db.boards) {
  for (const board of boards) {
    const sub = (board.children || []).find(item => item.id === id);
    if (sub) return sub;
  }
  return null;
}

function findBoardBySub(id, boards = db.boards) {
  return boards.find(board => (board.children || []).some(item => item.id === id)) || null;
}

function defaultSubId() {
  return db.boards[0] && db.boards[0].children[0] ? db.boards[0].children[0].id : '';
}

function discountRate(product) {
  const rule = db.settings && db.settings.discount;
  if (!rule || !rule.enabled) return 1;
  const sub = findSubBoard(product.boardId);
  const board = findBoardBySub(product.boardId);
  const matched = rule.boardIds.includes(product.boardId) || (board && rule.boardIds.includes(board.id));
  if (!matched) return 1;
  const percent = Number(rule.percent);
  return isFinite(percent) && percent > 0 && percent <= 100 ? percent / 100 : 1;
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
    discountAmount: 0,
    signature: '',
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
        discountAmount: Number(s.discountAmount) || 0,
        signature: s.signature || '',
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
      const originalPrice = Number(product.price) || 0;
      const rate = discountRate(product);
      const price = Math.round(originalPrice * rate * 100) / 100;
      const type = info.type || '收货';
      const factor = typeFactor(type);
      return {
        productId: product.id,
        name: product.name,
        model: product.model || '',
        spec: product.spec || '',
        unit: product.unit || '件',
        originalPrice,
        discountRate: rate,
        price,
        qty,
        type,
        factor,
        remark: info.remark || '',
        lineTotal: Math.round(price * qty * factor * 100) / 100,
        originalTotal: originalPrice * qty,
        savings: Math.max(0, Math.round((originalPrice - price) * qty * 100) / 100)
      };
    });
}

function currentOrder() {
  const items = sheetItems();
  return recalcOrder({
    id: sheet.id,
    no: sheet.no,
    date: sheet.date,
    customer: Object.assign({}, sheet.customer),
    items,
    total: items.reduce((sum, item) => sum + item.lineTotal, 0),
    originalTotal: items.reduce((sum, item) => sum + item.originalTotal, 0),
    savingsTotal: items.reduce((sum, item) => sum + item.savings, 0),
    discountAmount: Number(sheet.discountAmount) || 0,
    signature: sheet.signature || '',
    createdAt: sheet.createdAt
  });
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

/* ---------- 板块筛选 ---------- */

function validateBoardFilters() {
  if (filterBoardId && !db.boards.some(board => board.id === filterBoardId)) {
    filterBoardId = '';
    filterSubId = '';
  }
  if (filterSubId && !findSubBoard(filterSubId)) filterSubId = '';
}

function updateSubFilterOptions() {
  const board = db.boards.find(item => item.id === filterBoardId);
  $$('[data-filter-sub]').forEach(select => {
    select.innerHTML = '<option value="">全部子板块</option>' +
      (board ? (board.children || []).map(sub => `<option value="${sub.id}">${esc(sub.name)}</option>`).join('') : '');
    select.value = filterSubId;
    select.disabled = !board;
  });
}

function populateBoardFilters() {
  validateBoardFilters();
  $$('[data-filter-board]').forEach(select => {
    select.innerHTML = '<option value="">全部大板块</option>' +
      db.boards.map(board => `<option value="${board.id}">${esc(board.name)}</option>`).join('');
    select.value = filterBoardId;
  });
  updateSubFilterOptions();
}

function handleBoardFilter(type, value) {
  if (type === 'board') {
    filterBoardId = value;
    filterSubId = '';
    updateSubFilterOptions();
  } else {
    filterSubId = value;
  }
  $$('[data-filter-board]').forEach(select => { select.value = filterBoardId; });
  $$('[data-filter-sub]').forEach(select => { select.value = filterSubId; });
  renderAll();
}

/* ---------- 主界面：产品数量 ---------- */

function productRowHtml(product) {
  const info = sheet.qty[product.id] || {};
  const qty = Number(info.qty) || 0;
  const image = imageCache.get(product.id);
  const rate = discountRate(product);
  const finalPrice = Math.round((Number(product.price) || 0) * rate * 100) / 100;
  const priceHtml = rate < 1
    ? `单价 <s>¥${money(product.price)}</s> <span class="discount-price">¥${money(finalPrice)}</span>`
    : `单价 ¥${money(product.price)}`;
  return `
    <div class="product-row ${qty > 0 ? 'selected' : ''}" data-pid="${product.id}">
      <div class="pr-info">
        <div class="p-name">${esc(product.name)}</div>
        <div class="p-meta">型号：${esc(product.model || '—')}</div>
        <div class="p-spec">规格：${esc(product.spec || '—')}
          <button class="img-btn" data-img="${product.id}" aria-label="查看产品图片">${image ? `<img src="${esc(image)}" alt="">` : '图片'}</button>
        </div>
        <div class="p-price">${priceHtml}</div>
      </div>
      <div class="pr-qty">
        <div class="stepper">
          <button data-step="-1" aria-label="减少">−</button>
          <input type="number" min="0" step="1" value="${qty}" data-qty aria-label="数量">
          <button data-step="1" aria-label="增加">＋</button>
        </div>
        <div class="line-total">¥${money(qty * finalPrice)}</div>
        <button class="link-btn" data-clear-p="${product.id}">移除</button>
      </div>
    </div>`;
}

function renderHome() {
  const keyword = ($('#homeSearch').value || '').trim().toLowerCase();
  let products = db.products
    .filter(product => [product.name, product.model, product.spec].some(value => String(value || '').toLowerCase().includes(keyword)))
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  if (filterBoardId) products = products.filter(product => {
    const owner = findBoardBySub(product.boardId);
    return owner && owner.id === filterBoardId;
  });
  if (filterSubId) products = products.filter(product => product.boardId === filterSubId);
  let html = '';
  const renderBlock = (title, list) => {
    if (!list.length) return '';
    return `<div class="board-group"><h3 class="board-title">${esc(title)}</h3>${list.map(productRowHtml).join('')}</div>`;
  };

  db.boards.forEach(board => {
    const boardProducts = products.filter(product => {
      const owner = findBoardBySub(product.boardId);
      return owner && owner.id === board.id;
    });
    if (!boardProducts.length) return;
    html += `<div class="board-section"><div class="big-board-title">${esc(board.name)}</div>`;
    (board.children || []).forEach(sub => {
      const list = boardProducts.filter(product => product.boardId === sub.id);
      html += renderBlock(sub.name, list);
    });
    const others = boardProducts.filter(product => !(board.children || []).some(sub => sub.id === product.boardId));
    html += renderBlock('其他', others);
    html += '</div>';
  });

  const unassigned = products.filter(product => !findBoardBySub(product.boardId));
  html += renderBlock('未分类产品', unassigned);

  $('#homeProducts').innerHTML = html || '<div class="empty">暂无产品，请到“产品库”新增或批量导入</div>';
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
  $('#orderDiscount').value = sheet.discountAmount || 0;
  const preview = $('#signaturePreview');
  if (sheet.signature) {
    preview.src = sheet.signature;
    preview.style.display = 'block';
  } else {
    preview.removeAttribute('src');
    preview.style.display = 'none';
  }

  const items = sheetItems();
  $('#sheetItems').innerHTML = items.length
    ? items.map(item => `
      <div class="sheet-item" data-pid="${item.productId}">
        <div class="si-head">
          <span class="si-name">${esc(item.name)}</span>
          ${item.type === '收货' ? `<span class="badge">收货</span>` : `<span class="stamp ${item.type === '退货' ? 'return' : 'exchange'}">${item.type}</span>`}
        </div>
        <div class="si-meta">型号 ${esc(item.model || '—')} · 规格 ${esc(item.spec || '—')}</div>
        <div class="si-line">
          <span>${item.qty}${esc(item.unit)} × 原价 ¥${money(item.originalPrice)}</span>
          <span class="discount-price">折后 ¥${money(item.price)}</span>
          <strong class="line-total">¥${money(item.lineTotal)}</strong>
        </div>
        <div class="si-saving">${item.savings > 0 ? `优惠 ¥${money(item.savings)}` : '无折扣'}</div>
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
  const order = currentOrder();
  $('#sheetQty').textContent = items.reduce((sum, item) => sum + item.qty, 0);
  $('#sheetOriginal').textContent = '¥' + money(order.originalTotal);
  $('#sheetSaving').textContent = '¥' + money(order.savingsTotal);
  $('#sheetTotal').textContent = '¥' + money(order.payable);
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
    lines.push(`   数量：${item.qty}${item.unit || ''}  原价：¥${money(item.originalPrice)}  折后：¥${money(item.price)}  金额：¥${money(item.lineTotal)}  优惠：¥${money(item.savings)}  类型：${item.type || '收货'}`);
    if (item.remark) lines.push('   备注：' + item.remark);
  });
  lines.push('------------------------');
  lines.push('原价合计：¥' + money(order.originalTotal || 0));
  lines.push('商品优惠：¥' + money(order.savingsTotal || 0));
  lines.push('整单优惠：¥' + money(order.discountAmount || 0));
  lines.push('应付金额：¥' + money(order.payable != null ? order.payable : order.total));
  if (order.signature) lines.push('客户签名：已签名（详见清单图片）');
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

function openSignatureModal(initialDataUrl, onSave) {
  const modal = openModal('手写签名', `
    <div class="signature-pad"><canvas id="sigCanvas"></canvas></div>
    <p class="hint">请在上方区域手写签名，作为客户 / 收货人签收确认。</p>`,
    `<button class="btn ghost" id="sigClear">清除</button><button class="btn ghost" data-close>取消</button><button class="btn primary" id="sigSave">保存</button>`);

  const canvas = $('#sigCanvas', modal);
  const ctx = canvas.getContext('2d');
  let drawing = false;
  let last = null;

  requestAnimationFrame(() => {
    const rect = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.round(rect.width * dpr));
    canvas.height = Math.max(1, Math.round(rect.height * dpr));
    ctx.scale(dpr, dpr);
    ctx.lineWidth = 2.5;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#111827';
    if (initialDataUrl) {
      const image = new Image();
      image.onload = () => ctx.drawImage(image, 0, 0, rect.width, rect.height);
      image.src = initialDataUrl;
    }
  });

  const point = event => {
    const rect = canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };
  canvas.addEventListener('pointerdown', event => {
    event.preventDefault();
    drawing = true;
    last = point(event);
    try { canvas.setPointerCapture(event.pointerId); } catch (err) { /* 合成事件可能无活动指针 */ }
  });
  canvas.addEventListener('pointermove', event => {
    if (!drawing) return;
    event.preventDefault();
    const current = point(event);
    ctx.beginPath();
    ctx.moveTo(last.x, last.y);
    ctx.lineTo(current.x, current.y);
    ctx.stroke();
    last = current;
  });
  canvas.addEventListener('pointerup', () => { drawing = false; });
  canvas.addEventListener('pointercancel', () => { drawing = false; });

  $('#sigClear', modal).addEventListener('click', () => {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  });
  $('#sigSave', modal).addEventListener('click', () => {
    const scale = Math.min(1, 600 / canvas.width);
    const output = document.createElement('canvas');
    output.width = Math.max(1, Math.round(canvas.width * scale));
    output.height = Math.max(1, Math.round(canvas.height * scale));
    output.getContext('2d').drawImage(canvas, 0, 0, output.width, output.height);
    onSave(output.toDataURL('image/png'));
    modal.remove();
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

async function drawSheetCanvas(order) {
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
    push(`数量：${item.qty}${item.unit || ''}    原价：¥${money(item.originalPrice)}    折后：¥${money(item.price)}    优惠：¥${money(item.savings)}`, 24);
    push(`金额：¥${money(item.lineTotal)}    类型：${item.type || '收货'}`, 24);
    if (item.remark) push(`备注：${item.remark}`, 22, false, '#555');
    push('·', 16, false, '#ccc', 2);
  });

  push('────────────────────────────', 20, false, '#aaa', 10);
  push(`原价合计：¥${money(order.originalTotal || 0)}    商品优惠：¥${money(order.savingsTotal || 0)}`, 24, false, '#059669', 8);
  push(`整单优惠：¥${money(order.discountAmount || 0)}`, 24, false, '#059669', 8);
  push(`应付金额：¥${money(order.payable != null ? order.payable : order.total)}`, 34, true, '#dc2626', 10);

  let height = padding * 2;
  if (order.signature) height += 150;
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
  if (order.signature) {
    const signatureImage = await loadImageElement(order.signature);
    ctx.drawImage(signatureImage, padding, y + 10, 300, 120);
    ctx.font = '20px -apple-system,"PingFang SC","Microsoft YaHei",sans-serif';
    ctx.fillStyle = '#6b7280';
    ctx.fillText('客户 / 收货人签名', padding + 320, y + 80);
  }
  return canvas;
}

function canvasToBlob(canvas) {
  return new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
}

async function downloadSheetImage(order) {
  const canvas = await drawSheetCanvas(order);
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
  const blob = await canvasToBlob(await drawSheetCanvas(order));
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
  let list = db.products
    .filter(product => [product.name, product.model, product.spec].some(value => String(value || '').toLowerCase().includes(keyword)))
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  if (filterBoardId) list = list.filter(product => {
    const owner = findBoardBySub(product.boardId);
    return owner && owner.id === filterBoardId;
  });
  if (filterSubId) list = list.filter(product => product.boardId === filterSubId);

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

function boardOptions(selectedId) {
  return db.boards.map(board => `
    <optgroup label="${esc(board.name)}">
      ${(board.children || []).map(sub => `<option value="${sub.id}" ${sub.id === selectedId ? 'selected' : ''}>${esc(sub.name)}</option>`).join('')}
    </optgroup>`).join('');
}

function openProductForm(id) {
  const product = id ? db.products.find(item => item.id === id) : null;
  const modal = openModal(product ? '编辑产品' : '新增产品', `
    <label class="field"><span>产品名称 *</span><input id="fName" type="text" value="${esc(product ? product.name : '')}" placeholder="例如：轴承"></label>
    <label class="field"><span>型号</span><input id="fModel" type="text" value="${esc(product ? product.model : '')}" placeholder="例如：6205-2RS"></label>
    <label class="field"><span>规格</span><input id="fSpec" type="text" value="${esc(product ? product.spec : '')}" placeholder="例如：25×52×15"></label>
    <label class="field"><span>单价（元）*</span><input id="fPrice" type="number" min="0" step="0.01" value="${product ? product.price : 0}"></label>
    <label class="field"><span>所属板块</span><select id="fBoard">${boardOptions(product ? product.boardId : defaultSubId())}</select></label>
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
      unit: $('#fUnit', modal).value.trim() || '件',
      boardId: $('#fBoard', modal).value || defaultSubId()
    };
    if (product) Object.assign(product, fields);
    else db.products.push(Object.assign({ id: uid(), createdAt: Date.now() }, fields));
    saveData();
    modal.remove();
    renderAll();
    toast('产品已保存');
  });
}

function splitCsvLine(line) {
  const cells = [];
  let current = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '"') {
      if (quoted && line[i + 1] === '"') { current += '"'; i++; }
      else quoted = !quoted;
    } else if ((char === ',' || char === '\t') && !quoted) {
      cells.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  cells.push(current);
  return cells;
}

const BULK_HEADERS = {
  name: ['名称', '品名', '产品名称', '商品名称', '产品'],
  model: ['型号', '规格型号'],
  spec: ['规格', '尺寸'],
  price: ['单价', '价格', '售价'],
  stock: ['库存', '数量'],
  unit: ['单位']
};

function parseRows(rows) {
  const clean = rows.filter(row => row.some(cell => String(cell == null ? '' : cell).trim()));
  if (!clean.length) return [];
  let map = null;
  let start = 0;
  for (let i = 0; i < Math.min(5, clean.length); i++) {
    const cells = clean[i].map(cell => String(cell == null ? '' : cell).trim());
    const found = {};
    Object.keys(BULK_HEADERS).forEach(key => {
      const index = cells.findIndex(cell => BULK_HEADERS[key].some(word => cell.includes(word)));
      if (index >= 0) found[key] = index;
    });
    if (found.name !== undefined && found.price !== undefined) {
      map = found;
      start = i + 1;
      break;
    }
  }
  if (!map) map = { name: 0, model: 1, spec: 2, price: 3, stock: 4, unit: 5 };
  return clean.slice(start).map(row => {
    const get = key => map[key] !== undefined ? String(row[map[key]] == null ? '' : row[map[key]]).trim() : '';
    const name = get('name');
    const price = Number(get('price').replace(/[¥￥,\s]/g, ''));
    if (!name || !isFinite(price) || price < 0) return null;
    const stock = Number(get('stock').replace(/[,\s]/g, ''));
    return {
      id: uid(),
      name,
      model: get('model'),
      spec: get('spec'),
      price,
      stock: isFinite(stock) && stock >= 0 ? stock : 0,
      unit: get('unit') || '件',
      boardId: defaultSubId(),
      createdAt: Date.now()
    };
  }).filter(Boolean);
}

function parseBulkText(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n').filter(line => line.trim());
  return parseRows(lines.map(line => line.includes('\t') ? line.split('\t') : splitCsvLine(line)));
}

function openBulkImport() {
  const modal = openModal('批量导入产品', `
    <p class="hint">支持 .xlsx / .xls / .csv / .txt，也可直接粘贴 Excel 内容。若首行有“名称、单价”等表头，会自动按表头识别列。</p>
    <select id="bulkSheet" style="display:none;margin-bottom:10px"></select>
    <textarea id="bulkText" rows="8" placeholder="名称,型号,规格,单价,库存,单位"></textarea>
    <button class="btn ghost block" id="bulkFileBtn" style="margin-top:10px">选择 Excel / CSV 文件</button>
    <input id="bulkFile" type="file" accept=".xlsx,.xls,.csv,.txt" hidden>`,
    `<button class="btn ghost" data-close>取消</button><button class="btn primary" id="doImport">导入</button>`);

  let workbook = null;
  const showSheet = name => {
    if (!workbook || !workbook.Sheets[name]) return;
    const csv = XLSX.utils.sheet_to_csv(workbook.Sheets[name], { FS: '\t', blankrows: false });
    $('#bulkText', modal).value = csv.replace(/\r/g, '');
  };

  $('#bulkFileBtn', modal).addEventListener('click', () => $('#bulkFile', modal).click());
  $('#bulkFile', modal).addEventListener('change', event => {
    const file = event.target.files[0];
    if (!file) return;
    const extension = (file.name.split('.').pop() || '').toLowerCase();
    if (extension === 'xlsx' || extension === 'xls') {
      if (!window.XLSX) return toast('Excel 解析组件未加载');
      const reader = new FileReader();
      reader.onload = () => {
        try {
          workbook = XLSX.read(new Uint8Array(reader.result), { type: 'array' });
          const select = $('#bulkSheet', modal);
          select.innerHTML = workbook.SheetNames.map(name => `<option value="${esc(name)}">${esc(name)}</option>`).join('');
          select.style.display = workbook.SheetNames.length > 1 ? 'block' : 'none';
          showSheet(workbook.SheetNames[0]);
          toast('已读取 Excel，可检查下方内容');
        } catch (err) {
          toast('Excel 读取失败');
        }
      };
      reader.readAsArrayBuffer(file);
    } else {
      workbook = null;
      $('#bulkSheet', modal).style.display = 'none';
      const reader = new FileReader();
      reader.onload = () => { $('#bulkText', modal).value = reader.result; };
      reader.readAsText(file, 'UTF-8');
    }
  });
  $('#bulkSheet', modal).addEventListener('change', event => showSheet(event.target.value));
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

/* ---------- 板块管理 ---------- */

let activeSubId = null;
let checkedProducts = new Set();
let dragState = null;
let filterBoardId = '';
let filterSubId = '';
let statType = 'all';
let statYear = '';
let statMonth = '';
let statDay = '';

function moveProduct(productId, subId) {
  const product = db.products.find(item => item.id === productId);
  if (!product || !findSubBoard(subId)) return;
  product.boardId = subId;
  saveData();
  renderAll();
  toast('产品已移动到「' + findSubBoard(subId).name + '」');
}

function renderBoardProducts(board) {
  const subs = filterSubId ? (board.children || []).filter(sub => sub.id === filterSubId) : (board.children || []);
  const list = db.products.filter(product => subs.some(sub => sub.id === product.boardId));
  if (!list.length) return '<div class="empty">该板块暂无产品，可把产品拖到上方子板块</div>';
  return subs.map(sub => {
    const products = list.filter(product => product.boardId === sub.id);
    if (!products.length) return '';
    return `<div class="board-product-sub">${esc(sub.name)}</div>` + products.map(product => `
      <div class="board-product" data-product="${product.id}">
        <span class="drag-handle" data-drag="${product.id}" aria-label="拖动">⋮⋮</span>
        <input type="checkbox" data-check="${product.id}" ${checkedProducts.has(product.id) ? 'checked' : ''} aria-label="选择产品">
        <span class="grow"><strong>${esc(product.name)}</strong><small>${esc(product.model || '')} ${esc(product.spec || '')}</small></span>
        <span class="price">¥${money(product.price)}</span>
        <button class="mini-btn" data-edit-product="${product.id}">编辑</button>
      </div>`).join('');
  }).join('');
}

function renderBoardTree() {
  if (!activeSubId || !findSubBoard(activeSubId)) activeSubId = defaultSubId();
  const boards = filterBoardId ? db.boards.filter(board => board.id === filterBoardId) : db.boards;
  $('#boardTree').innerHTML = boards.map(board => `
    <div class="board-section">
      <div class="big-board-head" data-board="${board.id}">
        <strong>${esc(board.name)}</strong>
        <span>
          <button class="mini-btn" data-edit-board="${board.id}">编辑</button>
          <button class="mini-btn danger" data-del-board="${board.id}">删除</button>
        </span>
      </div>
      <div class="sub-chips">
        ${(board.children || []).map(sub => `
          <span class="chip-wrap">
            <button class="sub-chip ${sub.id === activeSubId ? 'active' : ''}" data-subboard="${sub.id}">${esc(sub.name)}</button>
            <button class="chip-mini" data-manage-sub="${board.id}" aria-label="管理子板块">⋯</button>
          </span>`).join('')}
        <button class="sub-chip add" data-add-sub="${board.id}">＋ 子板块</button>
      </div>
      ${renderBoardProducts(board)}
    </div>`).join('');
}

function openBoardForm(id) {
  const board = id ? db.boards.find(item => item.id === id) : null;
  const modal = openModal(board ? '编辑大板块' : '新增大板块', `
    <label class="field"><span>板块名称 *</span><input id="bName" type="text" value="${esc(board ? board.name : '')}" placeholder="例如：轴承类"></label>`,
    `<button class="btn ghost" data-close>取消</button><button class="btn primary" id="saveBoard">保存</button>`);
  $('#saveBoard', modal).addEventListener('click', () => {
    const name = $('#bName', modal).value.trim();
    if (!name) return toast('请输入板块名称');
    if (board) board.name = name;
    else db.boards.push({ id: uid(), name, children: [{ id: uid(), name: '默认子板块' }] });
    saveData();
    modal.remove();
    renderAll();
    toast('板块已保存');
  });
}

function openSubBoardForm(boardId, id) {
  const board = db.boards.find(item => item.id === boardId);
  if (!board) return;
  const sub = id ? (board.children || []).find(item => item.id === id) : null;
  const modal = openModal(sub ? '编辑子板块' : '新增子板块', `
    <label class="field"><span>子板块名称 *</span><input id="sName" type="text" value="${esc(sub ? sub.name : '')}" placeholder="例如：深沟球轴承"></label>`,
    `<button class="btn ghost" data-close>取消</button><button class="btn primary" id="saveSub">保存</button>`);
  $('#saveSub', modal).addEventListener('click', () => {
    const name = $('#sName', modal).value.trim();
    if (!name) return toast('请输入子板块名称');
    if (sub) sub.name = name;
    else board.children.push({ id: uid(), name });
    saveData();
    modal.remove();
    renderAll();
    toast('子板块已保存');
  });
}

function openSubBoardManager(boardId) {
  const board = db.boards.find(item => item.id === boardId);
  if (!board) return;
  const modal = openModal('管理子板块 · ' + board.name, `
    ${(board.children || []).map(sub => `
      <div class="manage-row">
        <span class="grow">${esc(sub.name)}</span>
        <button class="mini-btn" data-edit="${sub.id}">编辑</button>
        <button class="mini-btn danger" data-del="${sub.id}">删除</button>
      </div>`).join('')}`);
  modal.addEventListener('click', event => {
    const edit = event.target.closest('[data-edit]');
    const del = event.target.closest('[data-del]');
    if (edit) { modal.remove(); openSubBoardForm(boardId, edit.dataset.edit); }
    if (del) { modal.remove(); deleteSubBoard(boardId, del.dataset.del); }
  });
}

function deleteBoard(id) {
  if (db.boards.length <= 1) return toast('至少要保留一个大板块');
  if (!confirm('确定删除该大板块？旗下产品会移到其他板块。')) return;
  const board = db.boards.find(item => item.id === id);
  const target = db.boards.find(item => item.id !== id).children[0].id;
  db.products.forEach(product => {
    if ((board.children || []).some(sub => sub.id === product.boardId)) product.boardId = target;
  });
  db.boards = db.boards.filter(item => item.id !== id);
  activeSubId = target;
  saveData();
  renderAll();
  toast('大板块已删除');
}

function deleteSubBoard(boardId, subId) {
  const board = db.boards.find(item => item.id === boardId);
  if (!board || board.children.length <= 1) return toast('至少要保留一个子板块');
  if (!confirm('确定删除该子板块？产品会移到同板块的其他子板块。')) return;
  const target = board.children.find(item => item.id !== subId).id;
  db.products.forEach(product => { if (product.boardId === subId) product.boardId = target; });
  board.children = board.children.filter(item => item.id !== subId);
  activeSubId = target;
  saveData();
  renderAll();
  toast('子板块已删除');
}

function openBulkMove() {
  const ids = Array.from(checkedProducts);
  if (!ids.length) return toast('请先勾选要移动的产品');
  const modal = openModal('批量移动到板块', `
    <p class="hint">已选 ${ids.length} 个产品，请选择目标子板块。</p>
    <select id="moveTarget">${boardOptions(defaultSubId())}</select>`,
    `<button class="btn ghost" data-close>取消</button><button class="btn primary" id="doMove">移动</button>`);
  $('#doMove', modal).addEventListener('click', () => {
    const target = $('#moveTarget', modal).value;
    ids.forEach(id => {
      const product = db.products.find(item => item.id === id);
      if (product) product.boardId = target;
    });
    checkedProducts.clear();
    saveData();
    modal.remove();
    renderAll();
    toast('已移动 ' + ids.length + ' 个产品');
  });
}

function initDrag() {
  document.addEventListener('pointerdown', event => {
    const handle = event.target.closest('[data-drag]');
    if (!handle) return;
    event.preventDefault();
    dragState = { id: handle.dataset.drag, x: event.clientX, y: event.clientY, active: false, ghost: null, target: null };
  });
  document.addEventListener('pointermove', event => {
    if (!dragState) return;
    if (!dragState.active && Math.hypot(event.clientX - dragState.x, event.clientY - dragState.y) < 8) return;
    if (!dragState.active) {
      dragState.active = true;
      const product = db.products.find(item => item.id === dragState.id);
      const ghost = document.createElement('div');
      ghost.className = 'drag-ghost';
      ghost.textContent = product ? product.name : '移动中';
      document.body.appendChild(ghost);
      dragState.ghost = ghost;
    }
    dragState.ghost.style.left = (event.clientX + 12) + 'px';
    dragState.ghost.style.top = (event.clientY + 12) + 'px';
    $$('.sub-chip').forEach(chip => chip.classList.remove('drop-target'));
    const element = document.elementFromPoint(event.clientX, event.clientY);
    const chip = element && element.closest('[data-subboard]');
    if (chip) {
      chip.classList.add('drop-target');
      dragState.target = chip.dataset.subboard;
    } else {
      dragState.target = null;
    }
  });
  document.addEventListener('pointerup', () => {
    if (!dragState) return;
    if (dragState.active && dragState.target) moveProduct(dragState.id, dragState.target);
    if (dragState.ghost) dragState.ghost.remove();
    $$('.sub-chip').forEach(chip => chip.classList.remove('drop-target'));
    dragState = null;
  });
  document.addEventListener('pointercancel', () => {
    if (dragState && dragState.ghost) dragState.ghost.remove();
    dragState = null;
  });
}

/* ---------- 历史清单 ---------- */

function renderRecords() {
  const keyword = ($('#recordSearch').value || '').trim().toLowerCase();
  const orders = db.orders
    .filter(order => {
      if (!keyword) return true;
      const customer = order.customer || {};
      const haystack = [order.no, order.date, customer.name, customer.address, customer.recipient, customer.phone]
        .concat((order.items || []).flatMap(item => [item.name, item.model, item.spec, item.remark]))
        .map(value => String(value || '').toLowerCase())
        .join(' ');
      return haystack.includes(keyword);
    })
    .sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0));
  $('#recordList').innerHTML = orders.length
    ? orders.map(order => `
      <div class="list-item" data-order="${order.id}">
        <div class="item-head">
          <div>
            <div class="item-title">${esc(order.no)} ${order.paid ? '<span class="stamp paid">已付款</span>' : ''}</div>
            <div class="item-sub">${esc(order.date)} · ${esc((order.customer && order.customer.name) || '未填写客户')} · ${order.items.length} 种产品</div>
          </div>
          <div class="item-right"><div class="price">¥${money(order.payable != null ? order.payable : order.total)}</div></div>
        </div>
      </div>`).join('')
    : '<div class="empty">还没有保存的清单</div>';
}

function loadOrderIntoSheet(order) {
  sheet = {
    id: order.id,
    no: order.no,
    date: order.date || todayStr(),
    customer: Object.assign({ name: '', address: '', recipient: '', phone: '' }, order.customer || {}),
    qty: {},
    discountAmount: Number(order.discountAmount) || 0,
    signature: order.signature || '',
    createdAt: order.createdAt || Date.now()
  };
  let skipped = 0;
  (order.items || []).forEach(item => {
    let product = db.products.find(p => p.id === item.productId);
    if (!product) {
      product = db.products.find(p => p.name === item.name && (p.model || '') === (item.model || '') && (p.spec || '') === (item.spec || ''));
    }
    if (!product) { skipped++; return; }
    sheet.qty[product.id] = {
      qty: Number(item.qty) || 1,
      type: item.type || '收货',
      remark: item.remark || ''
    };
  });
  saveSheetState();
  renderAll();
  switchTab('sheet');
  toast('已载入清单，可修改后保存' + (skipped ? `（跳过 ${skipped} 个已删除产品）` : ''));
}

function openRecord(orderId) {
  const order = db.orders.find(item => item.id === orderId);
  if (!order) return;
  recalcOrder(order);
  const customer = order.customer || {};
  const modal = openModal('清单 ' + order.no, `
    <div class="detail-head"><strong>清单 ${esc(order.no)}</strong><span id="paidStamp" class="stamp paid" style="display:${order.paid ? 'inline-block' : 'none'}">已付款</span></div>
    <div class="detail-row"><span>日期</span><span>${esc(order.date)}</span></div>
    <div class="detail-row"><span>客户名称</span><span>${esc(customer.name || '—')}</span></div>
    <div class="detail-row"><span>收货地址</span><span>${esc(customer.address || '—')}</span></div>
    <div class="detail-row"><span>收货人</span><span>${esc(customer.recipient || '—')}</span></div>
    <div class="detail-row"><span>联系方式</span><span>${esc(customer.phone || '—')}</span></div>
    <div style="border-top:1px solid var(--line);margin:8px 0"></div>
    ${order.items.map(item => {
      const value = itemValues(item);
      return `
      <div class="detail-line">
        <div class="item-title">
          ${esc(item.name)}
          ${value.type === '收货' ? `<span class="badge">收货</span>` : `<span class="stamp ${value.type === '退货' ? 'return' : 'exchange'}">${value.type}</span>`}
        </div>
        <div class="item-sub">型号 ${esc(item.model || '—')} · 规格 ${esc(item.spec || '—')}</div>
        <div class="detail-row"><span>${value.qty}${esc(item.unit || '')} × 原价 ¥${money(value.original)} <span class="discount-price">折后 ¥${money(value.price)}</span></span><span class="price">¥${money(value.lineTotal)}</span></div>
        ${value.savings > 0 ? `<div class="item-sub">优惠 ¥${money(value.savings)}</div>` : ''}
        ${item.remark ? `<div class="item-sub">备注：${esc(item.remark)}</div>` : ''}
      </div>`;
    }).join('')}
    <div class="detail-row"><span>原价合计</span><span>¥${money(order.originalTotal || 0)}</span></div>
    <div class="detail-row"><span>商品优惠</span><span class="save-text">¥${money(order.savingsTotal || 0)}</span></div>
    <div class="detail-row"><span>整单优惠</span><span class="save-text">¥${money(order.discountAmount || 0)}</span></div>
    <div class="detail-row"><span>应付金额</span><span class="price">¥${money(order.payable != null ? order.payable : order.total)}</span></div>
    ${order.signature ? `<div class="detail-line"><div class="item-sub">客户 / 收货人签名</div><img class="signature-preview" src="${esc(order.signature)}" alt="签名"></div>` : ''}`,
    `<button class="btn ghost" data-close>关闭</button>
     <button class="btn ghost" id="recordEdit">跳转到清单</button>
     <button class="btn ghost" id="recordPaid">${order.paid ? '取消已付款' : '标记已付款'}</button>
     <button class="btn ghost" id="recordSignature">${order.signature ? '重新签名' : '手写签名'}</button>
     <button class="btn ghost" id="recordText">文本</button>
     <button class="btn primary" id="recordImage">图片</button>
     <button class="btn danger" id="recordDelete">删除</button>`);

  $('#recordPaid', modal).addEventListener('click', event => {
    order.paid = !order.paid;
    saveData();
    $('#paidStamp', modal).style.display = order.paid ? 'inline-block' : 'none';
    event.target.textContent = order.paid ? '取消已付款' : '标记已付款';
    renderAll();
    toast(order.paid ? '已标记为已付款' : '已取消已付款');
  });
  $('#recordSignature', modal).addEventListener('click', () => {
    openSignatureModal(order.signature, dataUrl => {
      order.signature = dataUrl;
      saveData();
      modal.remove();
      openRecord(order.id);
      toast('签名已保存');
    });
  });
  $('#recordEdit', modal).addEventListener('click', () => {
    modal.remove();
    loadOrderIntoSheet(order);
  });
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

/* ---------- 统计 ---------- */

function populateStatFilters() {
  const dates = db.orders.map(order => String(order.date || '')).filter(Boolean);
  const years = Array.from(new Set(dates.map(date => date.slice(0, 4)))).sort();
  const months = Array.from(new Set(dates.map(date => date.slice(5, 7)))).sort();
  const days = Array.from(new Set(dates.map(date => date.slice(8, 10)))).sort();
  if (statYear && !years.includes(statYear)) statYear = '';
  if (statMonth && !months.includes(statMonth)) statMonth = '';
  if (statDay && !days.includes(statDay)) statDay = '';
  const fill = (id, options, current, label) => {
    const select = $(id);
    select.innerHTML = `<option value="">${label}</option>` + options.map(value => `<option value="${value}">${value}</option>`).join('');
    select.value = current;
  };
  fill('#statYear', years, statYear, '全部年份');
  fill('#statMonth', months, statMonth, '全部月份');
  fill('#statDay', days, statDay, '全部日期');
  $('#statType').value = statType;
}

function getStatRows() {
  const rows = [];
  db.orders.forEach(order => {
    const date = String(order.date || '');
    if (statYear && date.slice(0, 4) !== statYear) return;
    if (statMonth && date.slice(5, 7) !== statMonth) return;
    if (statDay && date.slice(8, 10) !== statDay) return;
    const total = Number(order.total) || 0;
    const payable = order.payable != null ? Number(order.payable) : total;
    const ratio = total !== 0 ? payable / total : 1;
    (order.items || []).forEach(item => {
      const value = itemValues(item);
      if (statType !== 'all' && value.type !== (statType === 'sale' ? '收货' : statType === 'return' ? '退货' : '换货')) return;
      let amount = value.lineTotal * ratio;
      if ((value.type === '退货' || value.type === '换货') && !order.paid) amount = 0;
      rows.push({
        name: item.name || '',
        model: item.model || '',
        qty: value.qty,
        price: value.price,
        amount: Math.round(amount * 100) / 100,
        type: value.type,
        date
      });
    });
  });
  return rows;
}

function aggregateStatRows(rows) {
  const map = new Map();
  rows.forEach(row => {
    const key = `${row.name}|${row.model}|${row.price}|${row.type}`;
    if (!map.has(key)) {
      map.set(key, { name: row.name, model: row.model, qty: 0, price: row.price, amount: 0, type: row.type });
    }
    const target = map.get(key);
    target.qty += row.qty;
    target.amount = Math.round((target.amount + row.amount) * 100) / 100;
  });
  return Array.from(map.values());
}

function renderStatsPage() {
  populateStatFilters();
  const rows = getStatRows();
  const aggregated = aggregateStatRows(rows);
  const sale = rows.filter(row => row.type === '收货').reduce((sum, row) => sum + row.amount, 0);
  const returned = rows.filter(row => row.type === '退货').reduce((sum, row) => sum + row.amount, 0);
  const exchangeQty = rows.filter(row => row.type === '换货').reduce((sum, row) => sum + row.qty, 0);
  $('#statSaleAmount').textContent = '¥' + money(sale);
  $('#statReturnAmount').textContent = '¥' + money(Math.abs(returned));
  $('#statExchangeQty').textContent = exchangeQty;
  $('#statRowCount').textContent = aggregated.length;

  $('#statTable').innerHTML = aggregated.length
    ? `<div class="stat-row stat-head"><span>名称</span><span>型号</span><span>数量</span><span>单价</span><span>总金额</span></div>` +
      aggregated.map(row => `
        <div class="stat-row">
          <span>${esc(row.name)}</span>
          <span>${esc(row.model || '—')}</span>
          <span>${row.qty}</span>
          <span>¥${money(row.price)}</span>
          <span class="price">¥${money(row.amount)}</span>
        </div>`).join('')
    : '<div class="empty">当前筛选条件下没有统计记录</div>';
}

function exportStatsExcel() {
  const rows = aggregateStatRows(getStatRows()).map(row => ({
    '名称': row.name,
    '型号': row.model,
    '数量': row.qty,
    '单价': Number(row.price),
    '总金额': Number(row.amount)
  }));
  if (!rows.length) return toast('没有可导出的统计记录');
  if (!window.XLSX) return toast('Excel 组件未加载');
  const sheet = XLSX.utils.json_to_sheet(rows, { header: ['名称', '型号', '数量', '单价', '总金额'] });
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, '统计');
  const buffer = XLSX.write(workbook, { bookType: 'xlsx', type: 'array' });
  const url = URL.createObjectURL(new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `统计_${todayStr()}.xlsx`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  toast('统计表已导出');
}

/* ---------- 我的：统计与备份 ---------- */

function renderDiscountSettings() {
  const rule = db.settings.discount;
  $('#discountEnabled').checked = !!rule.enabled;
  $('#discountPercent').value = rule.percent;
  $('#discountBoards').innerHTML = db.boards.map(board => `
    <label class="check-line"><input type="checkbox" data-rule-board="${board.id}" ${rule.boardIds.includes(board.id) ? 'checked' : ''}> ${esc(board.name)}（整个大板块）</label>
    ${(board.children || []).map(sub => `<label class="check-line sub"><input type="checkbox" data-rule-sub="${sub.id}" ${rule.boardIds.includes(sub.id) ? 'checked' : ''}> ${esc(sub.name)}</label>`).join('')}
  `).join('');
}

function renderStats() {
  $('#statProducts').textContent = db.products.length;
  $('#statRecords').textContent = db.orders.length;
  $('#statToday').textContent = db.orders.filter(order => (order.date || '') === todayStr()).length;
  $('#statAmount').textContent = '¥' + money(db.orders.reduce((sum, order) => sum + (Number(order.payable != null ? order.payable : order.total) || 0), 0));
}

function exportData() {
  const payload = Object.assign({}, db, { images: Object.fromEntries(imageCache), sheet });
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
      db = normalizeData(parsed);
      if (parsed.sheet) sheet = Object.assign(blankSheet(), parsed.sheet);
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
  populateBoardFilters();
  renderHome();
  renderSheet();
  renderBoardTree();
  renderProducts();
  renderRecords();
  renderStatsPage();
  renderStats();
  renderDiscountSettings();
}

function switchTab(tab) {
  $$('.tab').forEach(button => button.classList.toggle('active', button.dataset.tab === tab));
  $$('.page').forEach(page => page.classList.remove('active'));
  $('#tab-' + tab).classList.add('active');
  const titles = {
    home: ['产品', '点加减号填数量，自动汇总清单'],
    sheet: ['清单', '客户信息 / 原价 / 折扣价 / 总金额'],
    board: ['板块', '自定义大板块与子板块，拖拽移动产品'],
    products: ['产品库', '新增、编辑、批量导入与图片'],
    records: ['记录', '已保存的清单'],
    stats: ['统计', '卖出 / 退货 / 换货筛选与导出'],
    me: ['我的', '计数、折扣设置与数据管理']
  };
  $('#pageTitle').textContent = titles[tab][0];
  $('#pageSubtitle').textContent = titles[tab][1];
  const refresh = {
    home: renderHome,
    sheet: renderSheet,
    board: renderBoardTree,
    products: renderProducts,
    records: renderRecords,
    stats: renderStatsPage,
    me: () => { renderStats(); renderDiscountSettings(); }
  };
  if (refresh[tab]) refresh[tab]();
  window.scrollTo(0, 0);
}

function bindEvents() {
  $$('.tab').forEach(button => button.addEventListener('click', () => switchTab(button.dataset.tab)));
  $$('[data-filter-board]').forEach(select => select.addEventListener('change', event => handleBoardFilter('board', event.target.value)));
  $$('[data-filter-sub]').forEach(select => select.addEventListener('change', event => handleBoardFilter('sub', event.target.value)));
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
    if (line) line.textContent = '¥' + money(value * Math.round((Number(product.price) || 0) * discountRate(product) * 100) / 100);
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
      renderSheet();
    }
  });

  $('#orderDiscount').addEventListener('input', event => {
    sheet.discountAmount = Number(event.target.value) || 0;
    saveSheetState();
    updateSheetTotals();
  });
  $('#openSignature').addEventListener('click', () => {
    openSignatureModal(sheet.signature, dataUrl => {
      sheet.signature = dataUrl;
      saveSheetState();
      renderSheet();
      toast('签名已保存到本机');
    });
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

  $('#addBoard').addEventListener('click', () => openBoardForm(null));
  $('#bulkMove').addEventListener('click', openBulkMove);
  $('#boardTree').addEventListener('click', event => {
    const sub = event.target.closest('[data-subboard]');
    if (sub) { activeSubId = sub.dataset.subboard; renderBoardTree(); return; }
    const addSub = event.target.closest('[data-add-sub]');
    if (addSub) return openSubBoardForm(addSub.dataset.addSub, null);
    const manageSub = event.target.closest('[data-manage-sub]');
    if (manageSub) return openSubBoardManager(manageSub.dataset.manageSub);
    const editBoard = event.target.closest('[data-edit-board]');
    if (editBoard) return openBoardForm(editBoard.dataset.editBoard);
    const delBoard = event.target.closest('[data-del-board]');
    if (delBoard) return deleteBoard(delBoard.dataset.delBoard);
    const editProduct = event.target.closest('[data-edit-product]');
    if (editProduct) return openProductForm(editProduct.dataset.editProduct);
  });
  $('#boardTree').addEventListener('input', event => {
    const check = event.target.closest('[data-check]');
    if (!check) return;
    if (check.checked) checkedProducts.add(check.dataset.check);
    else checkedProducts.delete(check.dataset.check);
  });
  initDrag();

  $('#saveDiscount').addEventListener('click', () => {
    const percent = Number($('#discountPercent').value);
    if (!isFinite(percent) || percent <= 0 || percent > 100) return toast('折扣率需在 1～100 之间');
    const boardIds = [];
    $$('[data-rule-board]').forEach(input => { if (input.checked) boardIds.push(input.dataset.ruleBoard); });
    $$('[data-rule-sub]').forEach(input => { if (input.checked) boardIds.push(input.dataset.ruleSub); });
    db.settings.discount = { enabled: $('#discountEnabled').checked, percent, boardIds };
    saveData();
    renderAll();
    toast('折扣设置已保存');
  });

  $('#recordSearch').addEventListener('input', renderRecords);

  $('#statType').addEventListener('change', event => { statType = event.target.value; renderStatsPage(); });
  $('#statYear').addEventListener('change', event => { statYear = event.target.value; renderStatsPage(); });
  $('#statMonth').addEventListener('change', event => { statMonth = event.target.value; renderStatsPage(); });
  $('#statDay').addEventListener('change', event => { statDay = event.target.value; renderStatsPage(); });
  $('#exportStats').addEventListener('click', exportStatsExcel);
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
    db = normalizeData({});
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
