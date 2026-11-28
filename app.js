'use strict';

const STORE_KEY = 'jxc_kai_dan_v2';
const SHEET_KEY = 'jxc_sheet_v2';
const OLD_KEY = 'jxc_kai_dan_v1';
const IMG_DB = 'jxc_images_v1';
const ITEM_TYPES = ['确认', '退货', '换新', '换货'];
const ITEM_DELIVERY_STATUSES = ['交付', '未到货', '待发'];
const STAMP_ORDER = ['交付', '未到货', '待发', '退货', '换货', '换新', '付款', '未付款'];
const ITEM_PAYMENT_STATUSES = ['付款', '未付款'];
const PAYMENT_STATUSES = ['未付款', '部分付款', '已付款'];
const DELIVERY_STATUSES = ['未发货', '部分收货', '已收货'];
const AFTER_SALES_STATUSES = ['正常', '待换货', '待厂家补发', '已补发'];
const ORDER_STATUSES = ['待处理', '完成'];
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
  const leaf = { id: uid(), name: '默认三级' };
  const sub = { id: uid(), name: '默认子板块', children: [leaf] };
  return [{ id: uid(), name: '默认板块', children: [sub] }];
}

function ensureBoardShape(boards) {
  boards.forEach(board => {
    if (!Array.isArray(board.children)) board.children = [];
    if (!board.children.length) board.children.push({ id: uid(), name: '默认子板块' });
    board.children.forEach(sub => {
      if (!Array.isArray(sub.children)) sub.children = [];
      if (!sub.children.length) sub.children.push({ id: uid(), name: '默认三级' });
    });
  });
  return boards;
}

function findNodePath(id, boards = db.boards) {
  if (!id) return null;
  for (const board of boards) {
    if (board.id === id) return { board, sub: null, leaf: null, level: 'board' };
    for (const sub of (board.children || [])) {
      if (sub.id === id) return { board, sub, leaf: null, level: 'sub' };
      const leaf = (sub.children || []).find(item => item.id === id);
      if (leaf) return { board, sub, leaf, level: 'leaf' };
    }
  }
  return null;
}

function findSubBoard(id, boards = db.boards) {
  const path = findNodePath(id, boards);
  return path ? path.sub : null;
}

function findLeafBoard(id, boards = db.boards) {
  const path = findNodePath(id, boards);
  return path ? path.leaf : null;
}

function findBoardBySub(id, boards = db.boards) {
  const path = findNodePath(id, boards);
  return path ? path.board : null;
}

function nodeName(id, boards = db.boards) {
  const path = findNodePath(id, boards);
  if (!path) return '未分类';
  if (path.level === 'board') return path.board.name;
  if (path.level === 'sub') return path.sub.name;
  return path.leaf.name;
}

function defaultSubId(boardId) {
  const board = boardId ? db.boards.find(item => item.id === boardId) : db.boards[0];
  return board && board.children[0] ? board.children[0].id : '';
}

function defaultLeafId(subId) {
  const sub = subId ? findSubBoard(subId) : (db.boards[0] && db.boards[0].children[0]);
  return sub && sub.children && sub.children[0] ? sub.children[0].id : '';
}

function typeFactor(type) {
  if (type === '退货' || type === '换新' || type === '换货') return -1;
  return 1;
}

function mapLegacyType(type) {
  if (type === '收货' || type === '确认') return '确认';
  if (type === '质量换新') return '换新';
  if (type === '厂家补发') return '换货';
  return ITEM_TYPES.includes(type) ? type : '确认';
}

function mapLegacyDelivery(type, status) {
  if (status === '已收' || status === '收到' || status === '到货' || status === '交付') return '交付';
  if (status === '未收到' || status === '未到货') return '未到货';
  if (status === '待厂家补发' || status === '待发') return '待发';
  if (type === '退货' || type === '换新' || type === '换货') return '待发';
  return '待发';
}

function normalizeOrderStatus(order) {
  order.paid = !!order.paid;
  if (!PAYMENT_STATUSES.includes(order.paymentStatus)) order.paymentStatus = order.paid ? '已付款' : '未付款';
  if (!DELIVERY_STATUSES.includes(order.deliveryStatus)) order.deliveryStatus = order.paid ? '已收货' : '未发货';
  if (!AFTER_SALES_STATUSES.includes(order.afterSalesStatus)) order.afterSalesStatus = '正常';
  if (!ORDER_STATUSES.includes(order.status)) order.status = order.paid ? '完成' : '待处理';
  const payable = Number(order.payable != null ? order.payable : order.total) || 0;
  const paidAmount = Number(order.paidAmount);
  order.paidAmount = isFinite(paidAmount) ? Math.round(paidAmount * 100) / 100 : 0;
  order.paid = order.paymentStatus === '已付款' || (payable > 0 && order.paidAmount >= payable);
  if (order.paid && order.paymentStatus === '未付款') order.paymentStatus = '已付款';
  return order;
}

function normalizeItemStatus(item) {
  if (!item.id) item.id = uid();
  item.type = mapLegacyType(item.type || '确认');
  item.deliveryStatus = mapLegacyDelivery(item.type, item.deliveryStatus);
  item.remark = item.remark || '';
  if (!ITEM_PAYMENT_STATUSES.includes(item.paymentStatus)) item.paymentStatus = '未付款';
  return item;
}

function statusClass(value) {
  if (value === '完成' || value === '已付款' || value === '已收货' || value === '交付' || value === '已补发' || value === '正常') return 'ok';
  if (value === '未付款' || value === '未发货' || value === '待处理' || value === '待发' || value === '未到货') return 'warn';
  if (value === '待换货' || value === '换新' || value === '换货') return 'info';
  if (value === '退货' || value === '确认') return 'orange';
  if (value === '部分付款' || value === '部分收货') return 'partial';
  return '';
}

function statusTag(label, value) {
  if (!value) return '';
  return `<span class="status-tag ${statusClass(value)}">${esc(label ? label + '：' : '')}${esc(value)}</span>`;
}

function itemVisibleTags(item) {
  return [item.type, item.deliveryStatus].filter(value => value && value !== '退货' && value !== '待发');
}

function itemTagsHtml(item) {
  return itemVisibleTags(item).map(value => statusTag('', value)).join('');
}

function payToggleHtml(value) {
  const paid = value === '付款';
  return `<div class="pay-toggle ${paid ? 'is-paid' : ''}">
    <button type="button" class="pay-option ${paid ? 'active' : ''}" data-pay="付款">付款</button>
    <button type="button" class="pay-option ${paid ? '' : 'active'}" data-pay="未付款">未付款</button>
  </div>`;
}

function updatePayToggle(field, value) {
  const paid = value === '付款';
  const toggle = $('.pay-toggle', field);
  if (toggle) toggle.classList.toggle('is-paid', paid);
  $$('.pay-option', field).forEach(btn => btn.classList.toggle('active', btn.dataset.pay === value));
}

function stampColor(value) {
  if (value === '确认' || value === '交付' || value === '完成' || value === '付款') return '#d92d20';
  return '#7c6bb8';
}

function itemStampLabels(item) {
  const values = [];
  if (item.deliveryStatus === '交付') values.push('交付');
  if (item.deliveryStatus === '未到货') values.push('未到货');
  if (item.deliveryStatus === '待发') values.push('待发');
  if (item.type === '退货') values.push('退货');
  if (item.type === '换货') values.push('换货');
  if (item.type === '换新') values.push('换新');
  if (ITEM_PAYMENT_STATUSES.includes(item.paymentStatus)) values.push(item.paymentStatus);
  return values.sort((a, b) => STAMP_ORDER.indexOf(a) - STAMP_ORDER.indexOf(b));
}

function useBigDeliveryStamp(item) {
  return item.type === '确认' && item.deliveryStatus === '交付' && item.paymentStatus === '付款';
}

function stampHtml(value, big = false) {
  return `<span class="quest-stamp ${big ? 'big' : ''}" style="color:${stampColor(value)}">${esc(value)}</span>`;
}

function itemSmallStampHtml(item, includeConfirm = false) {
  const labels = itemStampLabels(item).slice();
  if (includeConfirm && item.type === '确认' && !labels.includes('确认')) labels.unshift('确认');
  return labels.map(value => stampHtml(value)).join('');
}

function itemStampHtml(item, includeConfirm = false) {
  if (useBigDeliveryStamp(item)) {
    const extra = itemStampLabels(item)
      .filter(value => value !== '交付')
      .map(value => stampHtml(value))
      .join('');
    return stampHtml('交付', true) + extra;
  }
  return itemSmallStampHtml(item, includeConfirm);
}

function buildPendingLines(order) {
  const lines = [];
  const payable = Number(order.payable != null ? order.payable : order.total) || 0;
  const paid = Number(order.paidAmount) || 0;
  if (payable > paid && (order.paymentStatus === '未付款' || order.paymentStatus === '部分付款')) {
    lines.push(`待收款：¥${money(payable - paid)}`);
  }
  (order.items || []).forEach(item => {
    if (item.deliveryStatus === '待发') lines.push(`待发：${item.name} × ${item.qty}${item.unit || ''}`);
  });
  return lines;
}

function itemValues(item) {
  const qty = Number(item.qty) || 0;
  const price = Number(item.price) || 0;
  const original = Number(item.originalPrice != null ? item.originalPrice : price) || 0;
  const type = mapLegacyType(item.type || '确认');
  const factor = typeFactor(type);
  const paymentStatus = ITEM_PAYMENT_STATUSES.includes(item.paymentStatus) ? item.paymentStatus : '未付款';
  return {
    qty,
    price,
    original,
    type,
    factor,
    paymentStatus,
    lineTotal: Math.round(price * qty * factor * 100) / 100,
    originalTotal: original * qty,
    savings: Math.max(0, Math.round((original - price) * qty * 100) / 100)
  };
}

function recalcOrder(order) {
  const values = (order.items || []).map(itemValues);
  order.originalTotal = Math.round(values.reduce((sum, value) => sum + (value.type === '确认' ? value.originalTotal : 0), 0) * 100) / 100;
  order.savingsTotal = Math.round(values.reduce((sum, value) => sum + (value.type === '确认' ? value.savings : 0), 0) * 100) / 100;
  order.total = Math.round(values.reduce((sum, value) => sum + (value.type === '确认' ? value.lineTotal : 0), 0) * 100) / 100;
  order.discountAmount = Number(order.discountAmount) || 0;
  order.payable = Math.round((order.total - order.discountAmount) * 100) / 100;
  return order;
}

function normalizeData(parsed) {
  const data = parsed && typeof parsed === 'object' ? parsed : {};
  const products = Array.isArray(data.products) ? data.products : [];
  const boards = ensureBoardShape(Array.isArray(data.boards) && data.boards.length ? data.boards : defaultBoards());
  const boardIds = new Set(boards.map(board => board.id));
  const subIds = new Set();
  const leafIds = new Set();
  boards.forEach(board => {
    (board.children || []).forEach(sub => {
      subIds.add(sub.id);
      (sub.children || []).forEach(leaf => leafIds.add(leaf.id));
    });
  });
  const fallback = boards[0].children[0].children[0].id;
  products.forEach(product => {
    if (leafIds.has(product.boardId)) return;
    if (subIds.has(product.boardId)) {
      const sub = findSubBoard(product.boardId, boards);
      product.boardId = sub.children[0].id;
      return;
    }
    if (boardIds.has(product.boardId)) {
      const board = boards.find(item => item.id === product.boardId);
      product.boardId = board.children[0].children[0].id;
      return;
    }
    product.boardId = fallback;
  });
  const settings = Object.assign({ discount: { enabled: false, percent: 85, boardIds: [] } }, data.settings || {});
  settings.discount = Object.assign({ enabled: false, percent: 85, boardIds: [] }, settings.discount || {});
  if (!Array.isArray(settings.discount.boardIds)) settings.discount.boardIds = [];
  const orders = Array.isArray(data.orders) ? data.orders : [];
  orders.forEach(order => {
    order.paid = !!order.paid;
    order.signature = order.signature || '';
    const legacyPaid = order.paid || order.paymentStatus === '已付款';
    (order.items || []).forEach(item => {
      if (!ITEM_PAYMENT_STATUSES.includes(item.paymentStatus)) {
        item.paymentStatus = legacyPaid ? '付款' : '未付款';
      }
      normalizeItemStatus(item);
      item.originalPrice = item.originalPrice != null ? item.originalPrice : Number(item.price) || 0;
      item.lineTotal = Math.round((Number(item.price) || 0) * (Number(item.qty) || 0) * typeFactor(item.type) * 100) / 100;
      item.originalTotal = item.originalPrice * (Number(item.qty) || 0);
      item.savings = Math.max(0, Math.round((item.originalPrice - (Number(item.price) || 0)) * (Number(item.qty) || 0) * 100) / 100);
    });
    recalcOrder(order);
    normalizeOrderStatus(order);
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

function discountRate(product) {
  const rule = db.settings && db.settings.discount;
  if (!rule || !rule.enabled) return 1;
  const path = findNodePath(product.boardId);
  const ids = [product.boardId];
  if (path) {
    ids.push(path.board.id);
    if (path.sub) ids.push(path.sub.id);
    if (path.leaf) ids.push(path.leaf.id);
  }
  const matched = rule.boardIds.some(id => ids.includes(id));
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
    lines: [],
    paidAmount: 0,
    discountAmount: 0,
    signature: '',
    status: '待处理',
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
        lines: Array.isArray(s.lines) ? s.lines : [],
        paidAmount: Number(s.paidAmount) || 0,
        discountAmount: Number(s.discountAmount) || 0,
        signature: s.signature || '',
        status: s.status || '待处理',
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

function syncSheetLines(productId) {
  const total = Number((sheet.qty[productId] || {}).qty) || 0;
  const lines = (sheet.lines || []).filter(line => line.productId === productId);
  if (total <= 0) {
    (sheet.lines || []).filter(line => line.productId === productId)
      .forEach(line => { sheet.paidAmount = Math.round(((Number(sheet.paidAmount) || 0) - linePaidAmount(line)) * 100) / 100; });
    sheet.lines = (sheet.lines || []).filter(line => line.productId !== productId);
    return;
  }
  if (!lines.length) {
    sheet.lines.push({
      id: uid(),
      productId,
      qty: total,
      type: '确认',
      deliveryStatus: '待发',
      paymentStatus: '未付款',
      remark: ''
    });
    return;
  }
  const existing = Math.round(lines.reduce((sum, line) => sum + (Number(line.qty) || 0), 0));
  const delta = total - existing;
  if (delta === 0) return;
  if (delta > 0) {
    const before = linePaidAmount(lines[0]);
    lines[0].qty = (Number(lines[0].qty) || 0) + delta;
    sheet.paidAmount = Math.round(((Number(sheet.paidAmount) || 0) + linePaidAmount(lines[0]) - before) * 100) / 100;
  } else {
    let remaining = -delta;
    for (let i = lines.length - 1; i >= 0 && remaining > 0; i--) {
      const before = linePaidAmount(lines[i]);
      const take = Math.min(Number(lines[i].qty) || 0, remaining);
      lines[i].qty = (Number(lines[i].qty) || 0) - take;
      sheet.paidAmount = Math.round(((Number(sheet.paidAmount) || 0) + linePaidAmount(lines[i]) - before) * 100) / 100;
      remaining -= take;
    }
    sheet.lines = (sheet.lines || []).filter(line => line.productId !== productId || (Number(line.qty) || 0) > 0);
  }
}

function setQty(productId, qty) {
  const value = Math.max(0, Number(qty) || 0);
  if (value === 0) {
    delete sheet.qty[productId];
  } else {
    const old = sheet.qty[productId] || {};
    sheet.qty[productId] = {
      qty: value,
      type: mapLegacyType(old.type || '确认'),
      deliveryStatus: mapLegacyDelivery(mapLegacyType(old.type || '确认'), old.deliveryStatus || '待发'),
      paymentStatus: ITEM_PAYMENT_STATUSES.includes(old.paymentStatus) ? old.paymentStatus : '未付款',
      remark: old.remark || ''
    };
  }
  syncSheetLines(productId);
  saveSheetState();
}

function migrateSheetLines() {
  sheet.lines = Array.isArray(sheet.lines) ? sheet.lines : [];
  sheet.lines.forEach(line => { if (!line.id) line.id = uid(); });
  const covered = new Set(sheet.lines.filter(line => (Number(line.qty) || 0) > 0).map(line => line.productId));
  Object.keys(sheet.qty || {}).forEach(productId => {
    const info = sheet.qty[productId];
    if (!info || (Number(info.qty) || 0) <= 0 || covered.has(productId)) return;
    sheet.lines.push({
      id: uid(),
      productId,
      qty: Number(info.qty),
      type: mapLegacyType(info.type || '确认'),
      deliveryStatus: mapLegacyDelivery(mapLegacyType(info.type || '确认'), info.deliveryStatus || '待发'),
      paymentStatus: ITEM_PAYMENT_STATUSES.includes(info.paymentStatus) ? info.paymentStatus : '未付款',
      remark: info.remark || ''
    });
  });
  sheet.lines = sheet.lines.filter(line => (Number(line.qty) || 0) > 0);
}

function sheetItems() {
  migrateSheetLines();
  return (sheet.lines || []).map(line => {
    const product = db.products.find(entry => entry.id === line.productId);
    if (!product) return null;
    const qty = Number(line.qty) || 0;
    const originalPrice = Number(product.price) || 0;
    const rate = discountRate(product);
    const price = Math.round(originalPrice * rate * 100) / 100;
    const type = mapLegacyType(line.type || '确认');
    const factor = typeFactor(type);
    return {
      id: line.id,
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
      deliveryStatus: mapLegacyDelivery(type, line.deliveryStatus || '待发'),
      paymentStatus: ITEM_PAYMENT_STATUSES.includes(line.paymentStatus) ? line.paymentStatus : '未付款',
      remark: line.remark || '',
      lineTotal: Math.round(price * qty * factor * 100) / 100,
      originalTotal: originalPrice * qty,
      savings: Math.max(0, Math.round((originalPrice - price) * qty * 100) / 100)
    };
  }).filter(Boolean);
}

function findSheetLine(id) {
  return (sheet.lines || []).find(line => line.id === id);
}

function syncQtyFromLines(productId) {
  const total = (sheet.lines || [])
    .filter(line => line.productId === productId)
    .reduce((sum, line) => sum + (Number(line.qty) || 0), 0);
  if (total > 0) sheet.qty[productId] = Object.assign({}, sheet.qty[productId] || {}, { qty: total });
  else delete sheet.qty[productId];
}

function linePaidAmount(line, qty) {
  if (line.paymentStatus !== '付款') return 0;
  const product = db.products.find(entry => entry.id === line.productId);
  const unitPrice = product ? Math.round((Number(product.price) || 0) * discountRate(product) * 100) / 100 : 0;
  return Math.round(unitPrice * (qty != null ? qty : (Number(line.qty) || 0)) * 100) / 100;
}

function splitSheetLine(id) {
  const line = findSheetLine(id);
  if (!line) return;
  const qty = Number(line.qty) || 0;
  if (qty < 2) return toast('这条明细只有 1 件，无法拆分');
  const half = Math.floor(qty / 2);
  const clone = Object.assign({}, line, { id: uid(), qty: half });
  line.qty = qty - half;
  sheet.lines.push(clone);
  syncQtyFromLines(line.productId);
  saveSheetState();
  renderSheet();
}

function removeSheetLine(id) {
  const line = findSheetLine(id);
  if (!line) return;
  sheet.paidAmount = Math.round(((Number(sheet.paidAmount) || 0) - linePaidAmount(line)) * 100) / 100;
  sheet.lines = (sheet.lines || []).filter(entry => entry.id !== id);
  syncQtyFromLines(line.productId);
  saveSheetState();
  renderSheet();
}

function updateLineQty(id, qty) {
  const line = findSheetLine(id);
  if (!line) return;
  const nextQty = Math.max(1, Math.floor(Number(qty) || 1));
  const delta = linePaidAmount(line, nextQty) - linePaidAmount(line);
  sheet.paidAmount = Math.round(((Number(sheet.paidAmount) || 0) + delta) * 100) / 100;
  line.qty = nextQty;
  syncQtyFromLines(line.productId);
  saveSheetState();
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
    paymentStatus: '未付款',
    paidAmount: Number(sheet.paidAmount) || 0,
    deliveryStatus: '未发货',
    afterSalesStatus: '正常',
    status: sheet.status || '待处理',
    paid: false,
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
    filterLeafId = '';
  }
  const subPath = filterSubId ? findNodePath(filterSubId) : null;
  if (filterSubId && (!subPath || subPath.level !== 'sub')) filterSubId = '';
  const leafPath = filterLeafId ? findNodePath(filterLeafId) : null;
  if (filterLeafId && (!leafPath || leafPath.level !== 'leaf')) filterLeafId = '';
  if (filterSubId && filterBoardId && (!subPath || subPath.board.id !== filterBoardId)) {
    filterSubId = '';
    filterLeafId = '';
  }
  if (filterLeafId && filterSubId && (!leafPath || !leafPath.sub || leafPath.sub.id !== filterSubId)) {
    filterLeafId = '';
  }
  if (filterLeafId && !filterSubId && leafPath && leafPath.sub) {
    filterSubId = leafPath.sub.id;
    filterBoardId = leafPath.board.id;
  }
}

function productMatchesKeyword(product, keyword) {
  if (!keyword) return true;
  const path = findNodePath(product.boardId);
  const values = [product.name, product.model, product.spec];
  if (path) {
    values.push(path.board.name);
    if (path.sub) values.push(path.sub.name);
    if (path.leaf) values.push(path.leaf.name);
  }
  return values.some(value => String(value || '').toLowerCase().includes(keyword));
}

function productInSelectedBoard(product) {
  if (!filterBoardId) return true;
  const path = findNodePath(product.boardId);
  return !!(path && path.board.id === filterBoardId);
}

function tierFilteredProducts(products) {
  let list = products.filter(productInSelectedBoard);
  if (filterLeafId) {
    list = list.filter(product => product.boardId === filterLeafId);
  } else if (filterSubId) {
    list = list.filter(product => {
      const sub = findSubBoard(product.boardId);
      return sub && sub.id === filterSubId;
    });
  }
  return list;
}

function renderFilterPanels() {
  const subGroups = [];
  if (filterBoardId) {
    const board = db.boards.find(item => item.id === filterBoardId);
    (board ? board.children : []).forEach(sub => subGroups.push({ board, sub }));
  } else {
    db.boards.forEach(board => (board.children || []).forEach(sub => subGroups.push({ board, sub })));
  }
  const subHtml = subGroups.length
    ? subGroups.map(({ board, sub }) => `
        <button class="filter-chip ${sub.id === filterSubId ? 'active' : ''}" type="button" data-filter-tier="sub" data-filter-id="${sub.id}">
          ${esc(filterBoardId ? sub.name : board.name + ' / ' + sub.name)}
        </button>`).join('')
    : '<span class="muted">请先新增二级菜单</span>';

  const leafGroups = [];
  if (filterSubId) {
    const sub = findSubBoard(filterSubId);
    const path = findNodePath(filterSubId);
    (sub ? sub.children : []).forEach(leaf => leafGroups.push({ sub, leaf, board: path ? path.board : null }));
  } else if (filterBoardId) {
    const board = db.boards.find(item => item.id === filterBoardId);
    (board ? board.children : []).forEach(sub => (sub.children || []).forEach(leaf => leafGroups.push({ sub, leaf, board })));
  } else {
    db.boards.forEach(board => (board.children || []).forEach(sub => (sub.children || []).forEach(leaf => leafGroups.push({ sub, leaf, board }))));
  }
  const leafHtml = leafGroups.length
    ? leafGroups.map(({ sub, leaf, board }) => `
        <button class="filter-chip leaf ${leaf.id === filterLeafId ? 'active' : ''}" type="button" data-filter-tier="leaf" data-filter-id="${leaf.id}">
          ${esc(filterSubId ? leaf.name : sub.name + ' / ' + leaf.name)}
        </button>`).join('')
    : '<span class="muted">请先新增三级菜单</span>';

  $$('[data-tier-chips="sub"]').forEach(el => { el.innerHTML = subHtml; });
  $$('[data-tier-chips="leaf"]').forEach(el => { el.innerHTML = leafHtml; });
  const count = (filterSubId ? 1 : 0) + (filterLeafId ? 1 : 0);
  $$('[data-filter-toggle]').forEach(button => {
    button.textContent = count ? `筛选 ${count}` : '筛选';
    button.classList.toggle('active', count > 0);
  });
}

function populateBoardFilters() {
  validateBoardFilters();
  $$('[data-filter-board]').forEach(select => {
    select.innerHTML = '<option value="">全部大板块</option>' +
      db.boards.map(board => `<option value="${board.id}">${esc(board.name)}</option>`).join('');
    select.value = filterBoardId;
  });
  renderFilterPanels();
}

function handleBoardFilter(value) {
  filterBoardId = value;
  filterSubId = '';
  filterLeafId = '';
  activeSubId = null;
  activeLeafId = null;
  renderAll();
}

function toggleFilterTier(tier, id) {
  const path = findNodePath(id);
  if (!path) return;
  if (tier === 'sub' && path.level === 'sub') {
    if (filterSubId === id) {
      filterSubId = '';
      filterLeafId = '';
    } else {
      filterSubId = id;
      filterBoardId = path.board.id;
      if (filterLeafId) {
        const leafPath = findNodePath(filterLeafId);
        if (!leafPath || !leafPath.sub || leafPath.sub.id !== id) filterLeafId = '';
      }
    }
  } else if (tier === 'leaf' && path.level === 'leaf') {
    if (filterLeafId === id) {
      filterLeafId = '';
    } else {
      filterLeafId = id;
      filterSubId = path.sub.id;
      filterBoardId = path.board.id;
    }
  }
  renderAll();
}

function clearTierFilters() {
  filterSubId = '';
  filterLeafId = '';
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

function productGroupsHtml(products) {
  const renderBlock = (title, list) => {
    if (!list.length) return '';
    return `<div class="board-group"><h3 class="board-title">${esc(title)}</h3>${list.map(productRowHtml).join('')}</div>`;
  };
  let html = '';
  const boards = filterBoardId ? db.boards.filter(board => board.id === filterBoardId) : db.boards;
  boards.forEach(board => {
    const boardProducts = products.filter(product => {
      const path = findNodePath(product.boardId);
      return path && path.board.id === board.id;
    });
    if (!boardProducts.length) return;
    const subs = filterSubId ? (board.children || []).filter(sub => sub.id === filterSubId) : (board.children || []);
    let boardHtml = '';
    subs.forEach(sub => {
      const leaves = filterLeafId ? (sub.children || []).filter(leaf => leaf.id === filterLeafId) : (sub.children || []);
      leaves.forEach(leaf => {
        const list = boardProducts.filter(product => product.boardId === leaf.id);
        boardHtml += renderBlock(`${sub.name} / ${leaf.name}`, list);
      });
      const legacy = boardProducts.filter(product => product.boardId === sub.id);
      boardHtml += renderBlock(`${sub.name} / 未分类`, legacy);
    });
    if (!boardHtml) return;
    html += `<div class="board-section"><div class="big-board-title">${esc(board.name)}</div>${boardHtml}</div>`;
  });
  const unassigned = products.filter(product => !findNodePath(product.boardId));
  html += renderBlock('未分类产品', unassigned);
  return html;
}

function renderHome() {
  const keyword = ($('#homeSearch').value || '').trim().toLowerCase();
  const sorted = db.products.slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  let html = '';
  if (keyword) {
    const searched = sorted.filter(product => productMatchesKeyword(product, keyword) && productInSelectedBoard(product));
    html = `<div class="board-section"><div class="big-board-title">搜索结果（${searched.length}）</div>${
      searched.length ? searched.map(productRowHtml).join('') : '<div class="empty">当前大板块下没有匹配的搜索结果</div>'
    }</div>`;
  } else {
    html = productGroupsHtml(tierFilteredProducts(sorted));
  }
  $('#homeProducts').innerHTML = html || '<div class="empty">当前筛选条件下没有产品，请调整筛选或到“产品库”新增</div>';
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
      <div class="sheet-item ${sheet.status === '完成' && useBigDeliveryStamp(item) ? 'has-center-stamp' : ''}" data-line="${item.id}" data-pid="${item.productId}">
        ${sheet.status === '完成' && useBigDeliveryStamp(item) ? `<div class="sheet-stamp-center">${itemStampHtml(item)}</div>` : ''}
        <div class="si-head">
          <span class="si-name">${esc(item.name)}</span>
          <span class="si-badges">${itemSmallStampHtml(item, true)}</span>
        </div>
        <div class="si-meta">型号 ${esc(item.model || '—')} · 规格 ${esc(item.spec || '—')}</div>
        <div class="si-line">
          <span class="si-qty-control"><input type="number" class="line-qty" data-line-qty="${item.id}" min="1" step="1" value="${item.qty}">${esc(item.unit)} × 原价 ¥${money(item.originalPrice)}</span>
          <span class="si-price-stack"><span class="discount-price">折后 ¥${money(item.price)}</span><strong class="line-total">¥${money(item.lineTotal)}</strong></span>
        </div>
        <div class="si-saving">${item.savings > 0 ? `优惠 ¥${money(item.savings)}` : '无折扣'}</div>
        <div class="si-edit">
          <label><span>类型</span>
            <select data-type="${item.id}">
              ${ITEM_TYPES.map(type => `<option value="${type}" ${item.type === type ? 'selected' : ''}>${type}</option>`).join('')}
            </select>
          </label>
          <label><span>状态</span>
            <select data-delivery="${item.id}">
              ${ITEM_DELIVERY_STATUSES.map(status => `<option value="${status}" ${item.deliveryStatus === status ? 'selected' : ''}>${status}</option>`).join('')}
            </select>
          </label>
          <div class="pay-field" data-pay-toggle="${item.id}"><span>付款</span>
            ${payToggleHtml(item.paymentStatus)}
          </div>
          <label class="grow"><span>备注</span>
            <input type="text" data-remark="${item.id}" value="${esc(item.remark)}" placeholder="例如：换成种植剪 / 待发">
          </label>
          <div class="line-actions">
            <button type="button" class="mini-btn" data-split="${item.id}">拆分</button>
            <button type="button" class="mini-btn" data-remove-line="${item.id}">删除</button>
          </div>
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
  $('#sheetPaid').textContent = '¥' + money(order.paidAmount);
}

function saveSheet() {
  const items = sheetItems();
  if (!items.length) return toast('清单还没有产品');
  const existingIndex = db.orders.findIndex(order => order.id === sheet.id);
  const previous = existingIndex >= 0 ? db.orders[existingIndex] : null;
  const preserved = previous ? {
    paymentStatus: previous.paymentStatus,
    deliveryStatus: previous.deliveryStatus,
    afterSalesStatus: previous.afterSalesStatus,
    status: sheet.status || previous.status,
    paid: previous.paid
  } : {};
  const order = Object.assign(currentOrder(), preserved, {
    items: items.map(item => {
      const copy = normalizeItemStatus(Object.assign({}, item));
      delete copy.lineTotal;
      return copy;
    }),
    createdAt: previous ? previous.createdAt : Date.now(),
    updatedAt: Date.now()
  });
  recalcOrder(order);
  const allPaid = order.items.length > 0 && order.items.every(row => row.paymentStatus === '付款');
  const anyPaid = order.items.some(row => row.paymentStatus === '付款');
  order.paymentStatus = allPaid ? '已付款' : (anyPaid ? '部分付款' : '未付款');
  normalizeOrderStatus(order);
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
    '付款状态：' + (order.paymentStatus || '未付款') + '  已收：¥' + money(order.paidAmount || 0),
    '交付状态：' + (order.deliveryStatus || '未发货') + '  售后状态：' + (order.afterSalesStatus || '正常'),
    '订单状态：' + (order.status || '待处理'),
    '------------------------'
  ];
  order.items.forEach((item, index) => {
    lines.push(`${index + 1}. ${item.name}`);
    lines.push(`   型号：${item.model || '—'}  规格：${item.spec || '—'}`);
    lines.push(`   数量：${item.qty}${item.unit || ''}  原价：¥${money(item.originalPrice)}  折后：¥${money(item.price)}  金额：¥${money(item.lineTotal)}  优惠：¥${money(item.savings)}`);
    lines.push(`   类型：${mapLegacyType(item.type)}  状态：${mapLegacyDelivery(mapLegacyType(item.type), item.deliveryStatus)}  付款：${item.paymentStatus === '付款' ? '付款' : '未付款'}`);
    if (item.remark) lines.push('   备注：' + item.remark);
  });
  const pendingLines = buildPendingLines(order);
  if (pendingLines.length) {
    lines.push('------------------------');
    lines.push('待办事项：');
    pendingLines.forEach(line => lines.push('  ' + line));
  }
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

function drawCanvasStamp(ctx, text, x, y, big = false) {
  const color = stampColor(text);
  const width = big ? 180 : (text.length >= 3 ? 92 : 64);
  const height = big ? 92 : 42;
  const fontSize = big ? 42 : 19;
  ctx.save();
  ctx.translate(x + width / 2, y - height / 2 + 8);
  ctx.rotate(-0.12);
  ctx.globalAlpha = big ? 0.42 : 0.92;
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = big ? 4 : 2;
  ctx.strokeRect(-width / 2, -height / 2, width, height);
  ctx.lineWidth = 1.5;
  ctx.strokeRect(-width / 2 + 7, -height / 2 + 7, width - 14, height - 14);
  const corner = big ? 16 : 8;
  [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(([sx, sy]) => {
    const cx = sx * (width / 2 - 4);
    const cy = sy * (height / 2 - 4);
    ctx.beginPath();
    ctx.moveTo(cx - corner * sx, cy);
    ctx.lineTo(cx, cy);
    ctx.lineTo(cx, cy - corner * sy);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, big ? 4 : 2, 0, Math.PI * 2);
    ctx.fill();
  });
  ctx.font = `900 ${fontSize}px -apple-system,"PingFang SC","Microsoft YaHei",sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 0, big ? 2 : 1);
  ctx.restore();
}

function drawCanvasStamps(ctx, labels, x, y, big = false) {
  if (big) {
    drawCanvasStamp(ctx, '完成', x, y, true);
    return;
  }
  let cursor = x;
  labels.forEach(label => {
    const width = label.length >= 3 ? 92 : 64;
    drawCanvasStamp(ctx, label, cursor, y, false);
    cursor += width + 10;
  });
}

async function drawSheetCanvas(order) {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  const width = 1000;
  const padding = 40;
  const maxWidth = width - padding * 2;
  const blocks = [];
  const push = (text, size, bold, color, gap, stamps) => blocks.push({
    text: String(text || ''),
    font: `${bold ? 'bold ' : ''}${size}px -apple-system,"PingFang SC","Microsoft YaHei",sans-serif`,
    color: color || '#111',
    size,
    gap: gap == null ? 8 : gap,
    stamps
  });

  push('订货清单', 40, true, '#111', 14);
  push(`单号：${order.no}    日期：${order.date}`, 22, false, '#555');
  push(`客户名称：${order.customer.name || '—'}`, 24, true);
  push(`收货地址：${order.customer.address || '—'}`, 22, false, '#555');
  push(`收货人：${order.customer.recipient || '—'}    联系方式：${order.customer.phone || '—'}`, 22, false, '#555');
  push(`付款状态：${order.paymentStatus || '未付款'}    已收：¥${money(order.paidAmount || 0)}`, 22, true, '#2563eb');
  push(`交付状态：${order.deliveryStatus || '未发货'}    售后状态：${order.afterSalesStatus || '正常'}`, 22, false, '#555');
  push(`订单状态：${order.status || '待处理'}`, 24, true, '#dc2626');
  push('────────────────────────────', 20, false, '#aaa', 10);

  order.items.forEach((item, index) => {
    const normalizedItem = normalizeItemStatus(Object.assign({}, item));
    const title = `${index + 1}. ${normalizedItem.name}`;
    push(title, 26, true, '#111', 8);
    push(`型号：${normalizedItem.model || '—'}    规格：${normalizedItem.spec || '—'}`, 22, false, '#555');
    push(`数量：${normalizedItem.qty}${normalizedItem.unit || ''}    原价：¥${money(normalizedItem.originalPrice)}    折后：¥${money(normalizedItem.price)}    优惠：¥${money(normalizedItem.savings)}`, 24, false, '#111', 8, {
      labels: itemStampLabels(normalizedItem),
      big: useBigDeliveryStamp(normalizedItem),
      alignTop: true
    });
    push(`金额：¥${money(normalizedItem.lineTotal)}    类型：${normalizedItem.type}    状态：${normalizedItem.deliveryStatus}    付款：${normalizedItem.paymentStatus}`, 24);
    if (normalizedItem.remark) push(`备注：${normalizedItem.remark}`, 22, false, '#555');
    push('·', 16, false, '#ccc', 2);
  });

  const pendingLines = buildPendingLines(order);
  if (pendingLines.length) {
    push('────────────────────────────', 20, false, '#aaa', 10);
    push('待办事项', 26, true, '#dc2626');
    pendingLines.forEach(line => push(line, 22, false, '#dc2626'));
  }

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
    block.lines.forEach((line, lineIndex) => {
      y += block.size * 1.2;
      ctx.fillText(line, padding, y);
      if (lineIndex === 0 && block.stamps) {
        const stampsWidth = block.stamps.big ? 180 : block.stamps.labels.reduce((sum, label) => sum + (label.length >= 3 ? 92 : 64) + 10, 0);
        const stampX = block.stamps.big
          ? Math.max(padding, Math.min(width - padding - stampsWidth, padding + ctx.measureText(line).width / 2 - stampsWidth / 2))
          : Math.max(padding + 160, Math.min(width - padding - stampsWidth, padding + ctx.measureText(line).width + 24));
        const stampY = block.stamps.alignTop ? y + (block.stamps.big ? 44 : 12) : y;
        drawCanvasStamps(ctx, block.stamps.labels, stampX, stampY, block.stamps.big);
      }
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
  const sorted = db.products.slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  let list;
  if (keyword) {
    list = sorted.filter(product => productMatchesKeyword(product, keyword) && productInSelectedBoard(product));
  } else {
    list = tierFilteredProducts(sorted);
  }

  $('#productCount').textContent = db.products.length;
  $('#productList').innerHTML = list.length
    ? list.map(product => {
      const image = imageCache.get(product.id);
      const path = findNodePath(product.boardId);
      const category = path
        ? [path.board.name, path.sub && path.sub.name, path.leaf && path.leaf.name].filter(Boolean).join(' / ')
        : '未分类';
      return `
        <div class="list-item" data-pid="${product.id}">
          <div class="item-head">
            ${image ? `<img class="lib-thumb" src="${esc(image)}" alt="">` : ''}
            <div class="grow">
              <div class="item-title">${esc(product.name)}</div>
              <div class="item-sub">${esc(category)}</div>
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
    : '<div class="empty">当前筛选条件下没有产品，点击“新增”或“批量导入产品”</div>';
}

function boardOptions(selectedId) {
  return db.boards.map(board => (board.children || []).map(sub => `
    <optgroup label="${esc(board.name + ' / ' + sub.name)}">
      ${(sub.children || []).map(leaf => `<option value="${leaf.id}" ${leaf.id === selectedId ? 'selected' : ''}>${esc(leaf.name)}</option>`).join('')}
    </optgroup>`).join('')).join('');
}

function openProductForm(id) {
  const product = id ? db.products.find(item => item.id === id) : null;
  const modal = openModal(product ? '编辑产品' : '新增产品', `
    <label class="field"><span>产品名称 *</span><input id="fName" type="text" value="${esc(product ? product.name : '')}" placeholder="例如：轴承"></label>
    <label class="field"><span>型号</span><input id="fModel" type="text" value="${esc(product ? product.model : '')}" placeholder="例如：6205-2RS"></label>
    <label class="field"><span>规格</span><input id="fSpec" type="text" value="${esc(product ? product.spec : '')}" placeholder="例如：25×52×15"></label>
    <label class="field"><span>单价（元）*</span><input id="fPrice" type="number" min="0" step="0.01" value="${product ? product.price : 0}"></label>
    <label class="field"><span>所属板块</span><select id="fBoard">${boardOptions(product ? product.boardId : defaultLeafId())}</select></label>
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
      boardId: $('#fBoard', modal).value || defaultLeafId()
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
      boardId: defaultLeafId(),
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
let activeLeafId = null;
let checkedProducts = new Set();
let dragState = null;
let filterBoardId = '';
let filterSubId = '';
let filterLeafId = '';
let statType = 'all';
let statBoardId = '';
let statYear = '';
let statMonth = '';
let statDay = '';

function moveProduct(productId, targetId) {
  const product = db.products.find(item => item.id === productId);
  const path = findNodePath(targetId);
  if (!product || !path) return;
  let target = targetId;
  if (path.level === 'sub') target = defaultLeafId(path.sub.id);
  if (path.level === 'board') target = defaultLeafId(defaultSubId(path.board.id));
  product.boardId = target;
  saveData();
  renderAll();
  toast('产品已移动到「' + nodeName(target) + '」');
}

function boardProductRow(product) {
  return `
    <div class="board-product" data-product="${product.id}">
      <span class="drag-handle" data-drag="${product.id}" aria-label="拖动">⋮⋮</span>
      <input type="checkbox" data-check="${product.id}" ${checkedProducts.has(product.id) ? 'checked' : ''} aria-label="选择产品">
      <span class="grow"><strong>${esc(product.name)}</strong><small>${esc(product.model || '')} ${esc(product.spec || '')}</small></span>
      <span class="price">¥${money(product.price)}</span>
      <button class="mini-btn" data-edit-product="${product.id}">编辑</button>
    </div>`;
}

function renderBoardProducts(board) {
  const activeSubPath = activeSubId ? findNodePath(activeSubId) : null;
  const ownActiveSub = activeSubPath && activeSubPath.board.id === board.id ? activeSubId : '';
  const activeLeafPath = activeLeafId ? findNodePath(activeLeafId) : null;
  const subs = ownActiveSub ? (board.children || []).filter(sub => sub.id === ownActiveSub) : (board.children || []);
  let html = '';
  subs.forEach(sub => {
    const ownActiveLeaf = activeLeafPath && activeLeafPath.sub && activeLeafPath.sub.id === sub.id ? activeLeafId : '';
    const leaves = ownActiveLeaf ? (sub.children || []).filter(leaf => leaf.id === ownActiveLeaf) : (sub.children || []);
    leaves.forEach(leaf => {
      const list = db.products.filter(product => product.boardId === leaf.id);
      if (list.length) html += `<div class="board-product-sub">${esc(sub.name)} / ${esc(leaf.name)}</div>` + list.map(boardProductRow).join('');
    });
    const legacy = db.products.filter(product => product.boardId === sub.id);
    if (legacy.length) html += `<div class="board-product-sub">${esc(sub.name)} / 未分类</div>` + legacy.map(boardProductRow).join('');
  });
  return html || '<div class="empty">当前菜单下暂无产品，可把产品拖到上方菜单</div>';
}

function renderBoardTree() {
  if (filterBoardId && activeSubId) {
    const path = findNodePath(activeSubId);
    if (!path || !path.board || path.board.id !== filterBoardId) {
      activeSubId = '';
      activeLeafId = '';
    }
  }
  if (activeSubId === null || (activeSubId && !findSubBoard(activeSubId))) activeSubId = defaultSubId(filterBoardId);
  if (activeLeafId) {
    const leafPath = findNodePath(activeLeafId);
    if (!leafPath || !leafPath.sub || leafPath.sub.id !== activeSubId) activeLeafId = '';
  }
  const boards = filterBoardId ? db.boards.filter(board => board.id === filterBoardId) : db.boards;
  $('#boardTree').innerHTML = boards.map(board => {
    const boardActiveSub = activeSubId && findNodePath(activeSubId) && findNodePath(activeSubId).board.id === board.id ? activeSubId : '';
    const sub = boardActiveSub ? findSubBoard(boardActiveSub) : null;
    return `
      <div class="board-section">
        <div class="big-board-head" data-board="${board.id}">
          <strong>${esc(board.name)}</strong>
          <span>
            <button class="mini-btn" data-edit-board="${board.id}">编辑</button>
            <button class="mini-btn danger" data-del-board="${board.id}">删除</button>
          </span>
        </div>
        <div class="tier-label">二级菜单</div>
        <div class="sub-chips">
          ${(board.children || []).map(item => `
            <span class="chip-wrap">
              <button class="sub-chip ${item.id === boardActiveSub ? 'active' : ''}" data-subboard="${item.id}">${esc(item.name)}</button>
              <button class="chip-mini" data-manage-sub="${item.id}" aria-label="管理二级菜单">⋯</button>
            </span>`).join('')}
          <button class="sub-chip add" data-add-sub="${board.id}">＋ 二级菜单</button>
        </div>
        <div class="tier-label">三级菜单</div>
        <div class="leaf-chips">
          ${sub ? (sub.children || []).map(leaf => `
            <span class="chip-wrap">
              <button class="leaf-chip ${leaf.id === activeLeafId ? 'active' : ''}" data-leafboard="${leaf.id}">${esc(leaf.name)}</button>
              <button class="chip-mini" data-manage-leaf="${leaf.id}" aria-label="管理三级菜单">⋯</button>
            </span>`).join('') : '<span class="muted">先点一个二级菜单</span>'}
          ${sub ? `<button class="leaf-chip add" data-add-leaf="${sub.id}">＋ 三级菜单</button>` : ''}
        </div>
        ${renderBoardProducts(board)}
      </div>`;
  }).join('');
  updateSelectAllButton();
}

function visibleBoardProductIds() {
  return $$('#boardTree [data-check]').map(input => input.dataset.check).filter(Boolean);
}

function updateSelectAllButton() {
  const button = $('#selectBoardAll');
  if (!button) return;
  const ids = visibleBoardProductIds();
  const allSelected = ids.length > 0 && ids.every(id => checkedProducts.has(id));
  button.textContent = allSelected ? '取消全选' : '全选当前';
  button.classList.toggle('primary', allSelected);
  button.classList.toggle('ghost', !allSelected);
}

function toggleSelectAllVisible() {
  const ids = visibleBoardProductIds();
  if (!ids.length) return toast('当前筛选条件下没有产品');
  const allSelected = ids.every(id => checkedProducts.has(id));
  if (allSelected) {
    ids.forEach(id => checkedProducts.delete(id));
    toast('已取消全选');
  } else {
    ids.forEach(id => checkedProducts.add(id));
    toast('已全选当前筛选下的 ' + ids.length + ' 个产品');
  }
  renderBoardTree();
}

function openBoardForm(id) {
  const board = id ? db.boards.find(item => item.id === id) : null;
  const modal = openModal(board ? '编辑大板块' : '新增大板块', `
    <label class="field"><span>板块名称 *</span><input id="bName" type="text" value="${esc(board ? board.name : '')}" placeholder="例如：北京朝亚器械"></label>`,
    `<button class="btn ghost" data-close>取消</button><button class="btn primary" id="saveBoard">保存</button>`);
  $('#saveBoard', modal).addEventListener('click', () => {
    const name = $('#bName', modal).value.trim();
    if (!name) return toast('请输入板块名称');
    if (board) board.name = name;
    else db.boards.push({ id: uid(), name, children: [{ id: uid(), name: '默认子板块', children: [{ id: uid(), name: '默认三级' }] }] });
    saveData();
    modal.remove();
    renderAll();
    toast('大板块已保存');
  });
}

function openSubBoardForm(boardId, id) {
  const board = db.boards.find(item => item.id === boardId);
  if (!board) return;
  const sub = id ? (board.children || []).find(item => item.id === id) : null;
  const modal = openModal(sub ? '编辑二级菜单' : '新增二级菜单', `
    <label class="field"><span>二级菜单名称 *</span><input id="sName" type="text" value="${esc(sub ? sub.name : '')}" placeholder="例如：种植器械"></label>`,
    `<button class="btn ghost" data-close>取消</button><button class="btn primary" id="saveSub">保存</button>`);
  $('#saveSub', modal).addEventListener('click', () => {
    const name = $('#sName', modal).value.trim();
    if (!name) return toast('请输入二级菜单名称');
    if (sub) sub.name = name;
    else board.children.push({ id: uid(), name, children: [{ id: uid(), name: '默认三级' }] });
    saveData();
    modal.remove();
    renderAll();
    toast('二级菜单已保存');
  });
}

function openLeafBoardForm(subId, id) {
  const sub = findSubBoard(subId);
  if (!sub) return;
  if (!Array.isArray(sub.children)) sub.children = [];
  const leaf = id ? sub.children.find(item => item.id === id) : null;
  const modal = openModal(leaf ? '编辑三级菜单' : '新增三级菜单', `
    <label class="field"><span>三级菜单名称 *</span><input id="lName" type="text" value="${esc(leaf ? leaf.name : '')}" placeholder="例如：种植剪"></label>`,
    `<button class="btn ghost" data-close>取消</button><button class="btn primary" id="saveLeaf">保存</button>`);
  $('#saveLeaf', modal).addEventListener('click', () => {
    const name = $('#lName', modal).value.trim();
    if (!name) return toast('请输入三级菜单名称');
    if (leaf) leaf.name = name;
    else sub.children.push({ id: uid(), name });
    saveData();
    modal.remove();
    renderAll();
    toast('三级菜单已保存');
  });
}

function openSubBoardManager(subId) {
  const sub = findSubBoard(subId);
  if (!sub) return;
  const path = findNodePath(subId);
  const modal = openModal('管理二级菜单 · ' + sub.name, `
    <div class="manage-row">
      <span class="grow">${esc(sub.name)}</span>
      <button class="mini-btn" data-action="edit-sub">编辑</button>
      <button class="mini-btn danger" data-action="del-sub">删除</button>
    </div>
    <div class="tier-label">三级菜单</div>
    ${(sub.children || []).map(leaf => `
      <div class="manage-row">
        <span class="grow">${esc(leaf.name)}</span>
        <button class="mini-btn" data-action="edit-leaf" data-id="${leaf.id}">编辑</button>
        <button class="mini-btn danger" data-action="del-leaf" data-id="${leaf.id}">删除</button>
      </div>`).join('')}
    <button class="btn ghost block" data-action="add-leaf">＋ 三级菜单</button>`);
  modal.addEventListener('click', event => {
    const button = event.target.closest('[data-action]');
    if (!button) return;
    const action = button.dataset.action;
    if (action === 'edit-sub') { modal.remove(); openSubBoardForm(path.board.id, subId); }
    if (action === 'del-sub') { modal.remove(); deleteSubBoard(subId); }
    if (action === 'add-leaf') { modal.remove(); openLeafBoardForm(subId, null); }
    if (action === 'edit-leaf') { modal.remove(); openLeafBoardForm(subId, button.dataset.id); }
    if (action === 'del-leaf') { modal.remove(); deleteLeafBoard(subId, button.dataset.id); }
  });
}

function deleteBoard(id) {
  if (db.boards.length <= 1) return toast('至少要保留一个大板块');
  if (!confirm('确定删除该大板块？旗下产品会移到其他板块。')) return;
  const targetBoard = db.boards.find(item => item.id !== id);
  const target = targetBoard.children[0].children[0].id;
  db.products.forEach(product => {
    const path = findNodePath(product.boardId);
    if (path && path.board.id === id) product.boardId = target;
  });
  db.boards = db.boards.filter(item => item.id !== id);
  if (filterBoardId === id) { filterBoardId = ''; filterSubId = ''; filterLeafId = ''; }
  activeSubId = targetBoard.children[0].id;
  activeLeafId = target;
  saveData();
  renderAll();
  toast('大板块已删除');
}

function deleteSubBoard(subId) {
  const path = findNodePath(subId);
  if (!path || !path.board) return;
  const board = path.board;
  if (board.children.length <= 1) return toast('至少要保留一个二级菜单');
  if (!confirm('确定删除该二级菜单？产品会移到同板块的其他菜单。')) return;
  const targetSub = board.children.find(item => item.id !== subId);
  const target = targetSub.children[0].id;
  db.products.forEach(product => {
    const productPath = findNodePath(product.boardId);
    if (productPath && productPath.sub && productPath.sub.id === subId) product.boardId = target;
  });
  board.children = board.children.filter(item => item.id !== subId);
  if (filterSubId === subId) { filterSubId = ''; filterLeafId = ''; }
  activeSubId = targetSub.id;
  activeLeafId = target;
  saveData();
  renderAll();
  toast('二级菜单已删除');
}

function deleteLeafBoard(subId, leafId) {
  const sub = findSubBoard(subId);
  if (!sub) return;
  if (!Array.isArray(sub.children) || sub.children.length <= 1) return toast('至少要保留一个三级菜单');
  if (!confirm('确定删除该三级菜单？产品会移到同二级菜单的其他三级菜单。')) return;
  const target = sub.children.find(item => item.id !== leafId).id;
  db.products.forEach(product => { if (product.boardId === leafId) product.boardId = target; });
  sub.children = sub.children.filter(item => item.id !== leafId);
  if (filterLeafId === leafId) filterLeafId = '';
  activeLeafId = target;
  saveData();
  renderAll();
  toast('三级菜单已删除');
}

function openBulkMove() {
  const ids = Array.from(checkedProducts);
  if (!ids.length) return toast('请先勾选要移动的产品');
  const modal = openModal('批量移动到三级菜单', `
    <p class="hint">已选 ${ids.length} 个产品，请选择目标三级菜单。</p>
    <select id="moveTarget">${boardOptions(defaultLeafId())}</select>`,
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
    $$('.sub-chip, .leaf-chip').forEach(chip => chip.classList.remove('drop-target'));
    const element = document.elementFromPoint(event.clientX, event.clientY);
    const subChip = element && element.closest('[data-subboard]');
    const leafChip = element && element.closest('[data-leafboard]');
    if (subChip) {
      subChip.classList.add('drop-target');
      dragState.target = subChip.dataset.subboard;
    } else if (leafChip) {
      leafChip.classList.add('drop-target');
      dragState.target = leafChip.dataset.leafboard;
    } else {
      dragState.target = null;
    }
  });
  document.addEventListener('pointerup', () => {
    if (!dragState) return;
    if (dragState.active && dragState.target) moveProduct(dragState.id, dragState.target);
    if (dragState.ghost) dragState.ghost.remove();
    $$('.sub-chip, .leaf-chip').forEach(chip => chip.classList.remove('drop-target'));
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
      normalizeOrderStatus(order);
      if (!keyword) return true;
      const customer = order.customer || {};
      const haystack = [order.no, order.date, customer.name, customer.address, customer.recipient, customer.phone,
        order.paymentStatus, order.deliveryStatus, order.afterSalesStatus, order.status]
        .concat((order.items || []).flatMap(item => [item.name, item.model, item.spec, item.remark, item.type, item.deliveryStatus]))
        .map(value => String(value || '').toLowerCase())
        .join(' ');
      return haystack.includes(keyword);
    })
    .sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0));
  $('#recordList').innerHTML = orders.length
    ? orders.map(order => {
      return `
      <div class="list-item record-list-item" data-order="${order.id}">
        <span class="record-stamp-center">${stampHtml(order.status || '待处理', true)}</span>
        <div class="item-head">
          <div>
            <div class="item-title">${esc(order.no)}</div>
            <div class="item-sub">${esc(order.date)} · ${esc((order.customer && order.customer.name) || '未填写客户')} · ${order.items.length} 种产品 · ${esc(order.paymentStatus || '未付款')}</div>
          </div>
          <div class="item-right"><div class="price">¥${money(order.payable != null ? order.payable : order.total)}</div><div class="item-sub">已收 ¥${money(order.paidAmount || 0)}</div></div>
        </div>
      </div>`;
    }).join('')
    : '<div class="empty">还没有保存的清单</div>';
}

function loadOrderIntoSheet(order) {
  sheet = {
    id: order.id,
    no: order.no,
    date: order.date || todayStr(),
    customer: Object.assign({ name: '', address: '', recipient: '', phone: '' }, order.customer || {}),
    qty: {},
    lines: [],
    discountAmount: Number(order.discountAmount) || 0,
    signature: order.signature || '',
    status: order.status || '待处理',
    createdAt: order.createdAt || Date.now()
  };
  let skipped = 0;
  (order.items || []).forEach(rawItem => {
    const item = normalizeItemStatus(Object.assign({}, rawItem));
    let product = db.products.find(p => p.id === item.productId);
    if (!product) {
      product = db.products.find(p => p.name === item.name && (p.model || '') === (item.model || '') && (p.spec || '') === (item.spec || ''));
    }
    if (!product) { skipped++; return; }
    sheet.lines.push({
      id: item.id || uid(),
      productId: product.id,
      qty: Number(item.qty) || 1,
      type: item.type,
      deliveryStatus: item.deliveryStatus,
      paymentStatus: item.paymentStatus,
      remark: item.remark || ''
    });
    sheet.qty[product.id] = Object.assign({}, sheet.qty[product.id] || {}, { qty: Number(item.qty) || 1 });
  });
  (sheet.lines || []).forEach(line => syncQtyFromLines(line.productId));
  saveSheetState();
  renderAll();
  switchTab('sheet');
  toast('已载入清单，可修改后保存' + (skipped ? `（跳过 ${skipped} 个已删除产品）` : ''));
}

function openRecord(orderId) {
  const order = db.orders.find(item => item.id === orderId);
  if (!order) return;
  recalcOrder(order);
  normalizeOrderStatus(order);
  const customer = order.customer || {};
  const pendingLines = buildPendingLines(order);
  const payable = Number(order.payable != null ? order.payable : order.total) || 0;
  const paidAmount = Number(order.paidAmount) || 0;
  const refund = Math.round((paidAmount - payable) * 100) / 100;
  order.items.forEach(normalizeItemStatus);
  const modal = openModal('清单 ' + order.no, `
    <div class="detail-head"><strong>清单 ${esc(order.no)}</strong><span class="detail-date">${esc(order.date)}</span></div>
    <div class="detail-grid">
      <div><span>客户名称</span><strong>${esc(customer.name || '—')}</strong></div>
      <div><span>收货地址</span><strong>${esc(customer.address || '—')}</strong></div>
      <div><span>收货人</span><strong>${esc(customer.recipient || '—')}</strong></div>
      <div><span>联系方式</span><strong>${esc(customer.phone || '—')}</strong></div>
    </div>

    <div class="detail-section-title">明细状态</div>
    ${order.items.map(item => {
      normalizeItemStatus(item);
      const value = itemValues(item);
      return `
      <div class="detail-line detail-stamp-item">
        <div class="item-title"><span>${esc(item.name)}</span></div>
        <div class="item-sub">型号 ${esc(item.model || '—')} · 规格 ${esc(item.spec || '—')}</div>
        <div class="detail-row detail-price-row">
          <div class="detail-stamp-center">${itemStampHtml(item)}</div>
          <span>${value.qty}${esc(item.unit || '')} × 原价 ¥${money(value.original)} <span class="discount-price">折后 ¥${money(value.price)}</span></span><span class="price">¥${money(value.lineTotal)}</span>
        </div>
        ${value.savings > 0 ? `<div class="item-sub">优惠 ¥${money(value.savings)}</div>` : ''}
        <div class="si-edit">
          <label><span>类型</span><select data-record-item-type="${item.id}">${ITEM_TYPES.map(type => `<option value="${type}" ${item.type === type ? 'selected' : ''}>${type}</option>`).join('')}</select></label>
          <label><span>状态</span><select data-record-item-delivery="${item.id}">${ITEM_DELIVERY_STATUSES.map(status => `<option value="${status}" ${item.deliveryStatus === status ? 'selected' : ''}>${status}</option>`).join('')}</select></label>
          <div class="pay-field" data-record-pay="${item.id}"><span>付款</span>
            ${payToggleHtml(item.paymentStatus)}
          </div>
          <label class="grow"><span>备注</span><input type="text" data-record-item-remark="${item.id}" value="${esc(item.remark || '')}" placeholder="例如：换成种植剪 / 待发"></label>
        </div>
      </div>`;
    }).join('')}

    ${pendingLines.length ? `<div class="detail-section-title">待办事项</div>${pendingLines.map(line => `<div class="item-sub">${esc(line)}</div>`).join('')}` : ''}

    <div class="detail-grid detail-totals">
      <div><span>原价合计</span><strong>¥${money(order.originalTotal || 0)}</strong></div>
      <div><span>应付金额</span><strong class="price">¥${money(order.payable != null ? order.payable : order.total)}</strong></div>
      ${(order.savingsTotal || 0) > 0 ? `<div><span>商品优惠</span><strong class="save-text">¥${money(order.savingsTotal)}</strong></div>` : ''}
      ${(order.discountAmount || 0) > 0 ? `<div><span>整单优惠</span><strong class="save-text">¥${money(order.discountAmount)}</strong></div>` : ''}
      <div><span>已收金额</span><strong class="price" data-record-paid-amount>¥${money(order.paidAmount || 0)}</strong></div>
      <div class="refund-row" ${refund > 0 ? '' : 'hidden'}><span>退款</span><strong class="price" data-record-refund>¥${money(refund)}</strong></div>
    </div>
    ${order.signature ? `<div class="detail-line"><div class="item-sub">客户 / 收货人签名</div><img class="signature-preview" src="${esc(order.signature)}" alt="签名"></div>` : ''}`,
    `<button class="btn ghost" data-close>关闭</button>
     <button class="btn ghost" id="recordComplete">${order.status === '完成' ? '取消完成' : '标记完成'}</button>
     <button class="btn ghost" id="recordEdit">跳转到清单</button>
     <button class="btn ghost" id="recordSignature">${order.signature ? '重新签名' : '手写签名'}</button>
     <button class="btn ghost" id="recordText">文本</button>
     <button class="btn ghost" id="recordImage">图片</button>
     <button class="btn danger" id="recordDelete">删除</button>`);

  const refreshRecord = () => {
    saveData();
    const body = $('.modal-body', modal);
    const scrollTop = body ? body.scrollTop : 0;
    modal.remove();
    const nextModal = openRecord(order.id);
    const nextBody = nextModal && $('.modal-body', nextModal);
    if (nextBody) nextBody.scrollTop = scrollTop;
    renderAll();
  };

  const findItem = id => (order.items || []).find(item => item.id === id);
  const saveItemEdits = (reopen = false) => {
    $$('[data-record-item-type]', modal).forEach(select => {
      const item = findItem(select.dataset.recordItemType);
      if (!item) return;
      item.type = mapLegacyType(select.value);
      if (item.type !== '确认' && item.deliveryStatus === '交付') item.deliveryStatus = '待发';
      normalizeItemStatus(item);
    });
    $$('[data-record-item-delivery]', modal).forEach(select => {
      const item = findItem(select.dataset.recordItemDelivery);
      if (item) item.deliveryStatus = mapLegacyDelivery(item.type, select.value);
    });
    $$('[data-record-item-remark]', modal).forEach(input => {
      const item = findItem(input.dataset.recordItemRemark);
      if (item) item.remark = input.value.trim();
    });
    recalcOrder(order);
    normalizeOrderStatus(order);
    order.updatedAt = Date.now();
    if (sheet.id === order.id) {
      sheet.status = order.status;
      saveSheetState();
    }
    saveData();
    renderAll();
    if (reopen) {
      const body = $('.modal-body', modal);
      const scrollTop = body ? body.scrollTop : 0;
      modal.remove();
      const nextModal = openRecord(order.id);
      const nextBody = nextModal && $('.modal-body', nextModal);
      if (nextBody) nextBody.scrollTop = scrollTop;
    }
  };

  $$('select[data-record-item-type], select[data-record-item-delivery]', modal).forEach(select => {
    select.addEventListener('change', () => saveItemEdits(true));
  });
  $$('input[data-record-item-remark]', modal).forEach(input => {
    input.addEventListener('change', () => saveItemEdits(false));
  });
  modal.addEventListener('click', event => {
    const option = event.target.closest('.pay-option');
    if (!option) return;
    const field = option.closest('[data-record-pay]');
    if (!field) return;
    const item = findItem(field.dataset.recordPay);
    if (!item) return;
    const previous = item.paymentStatus;
    const next = option.dataset.pay;
    if (previous === next) return;
    const value = itemValues(item);
    const delta = Math.round(Math.abs(value.price) * value.qty * 100) / 100;
    if (next === '付款') order.paidAmount = Math.round(((Number(order.paidAmount) || 0) + delta) * 100) / 100;
    else order.paidAmount = Math.round(((Number(order.paidAmount) || 0) - delta) * 100) / 100;
    item.paymentStatus = next;
    recalcOrder(order);
    const allPaid = order.items.length > 0 && order.items.every(row => row.paymentStatus === '付款');
    const anyPaid = order.items.some(row => row.paymentStatus === '付款');
    order.paymentStatus = allPaid ? '已付款' : (anyPaid ? '部分付款' : '未付款');
    order.paid = allPaid || (order.payable > 0 && order.paidAmount >= order.payable);
    normalizeOrderStatus(order);
    order.updatedAt = Date.now();
    if (sheet.id === order.id) {
      sheet.status = order.status;
      saveSheetState();
    }
    saveData();
    renderAll();
    updatePayToggle(field, item.paymentStatus);
    const row = field.closest('.detail-line');
    const stampBox = row && $('.detail-stamp-center', row);
    if (stampBox) stampBox.innerHTML = itemStampHtml(item);
    const paidAmountEl = $('[data-record-paid-amount]', modal);
    if (paidAmountEl) paidAmountEl.textContent = '¥' + money(order.paidAmount);
    const nextRefund = Math.round(((Number(order.paidAmount) || 0) - (Number(order.payable != null ? order.payable : order.total) || 0)) * 100) / 100;
    const refundRow = $('.refund-row', modal);
    const refundEl = $('[data-record-refund]', modal);
    if (refundEl) refundEl.textContent = '¥' + money(nextRefund);
    if (refundRow) refundRow.hidden = !(nextRefund > 0);
  });

  $('#recordComplete', modal).addEventListener('click', () => {
    if (order.status === '完成') {
      order.status = '待处理';
      order.deliveryStatus = '部分收货';
      (order.items || []).forEach(row => {
        if (row.paymentStatus !== '付款') return;
        const value = itemValues(row);
        order.paidAmount = Math.round(((Number(order.paidAmount) || 0) - Math.round(Math.abs(value.price) * value.qty * 100) / 100) * 100) / 100;
        row.paymentStatus = '未付款';
      });
    } else {
      if (order.afterSalesStatus === '待厂家补发') return toast('还有待厂家补发，不能标记完成');
      (order.items || []).forEach(row => {
        if (row.paymentStatus === '付款') return;
        const value = itemValues(row);
        order.paidAmount = Math.round(((Number(order.paidAmount) || 0) + Math.round(Math.abs(value.price) * value.qty * 100) / 100) * 100) / 100;
        row.paymentStatus = '付款';
      });
      order.paymentStatus = '已付款';
      order.deliveryStatus = '已收货';
      order.status = '完成';
      order.paid = true;
    }
    recalcOrder(order);
    normalizeOrderStatus(order);
    order.updatedAt = Date.now();
    if (sheet.id === order.id) {
      sheet.status = order.status;
      saveSheetState();
    }
    refreshRecord();
    toast(order.status === '完成' ? '订单已标记完成' : '订单已改为待处理');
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
  return modal;
}

/* ---------- 统计 ---------- */

function populateStatFilters() {
  const dates = db.orders.map(order => String(order.date || '')).filter(Boolean);
  const years = Array.from(new Set(dates.map(date => date.slice(0, 4)))).sort();
  const months = Array.from(new Set(dates.map(date => date.slice(5, 7)))).sort();
  const days = Array.from(new Set(dates.map(date => date.slice(0, 10)))).sort();
  if (statYear && !years.includes(statYear)) statYear = '';
  if (statMonth && !months.includes(statMonth)) statMonth = '';
  if (statDay && !days.includes(statDay)) statDay = '';
  const boards = db.boards.map(board => ({ value: board.id, label: board.name }));
  if (statBoardId && !boards.some(board => board.value === statBoardId)) statBoardId = '';
  const fill = (id, options, current, label) => {
    const select = $(id);
    select.innerHTML = `<option value="">${label}</option>` + options.map(option => {
      const value = typeof option === 'string' ? option : option.value;
      const text = typeof option === 'string' ? option : option.label;
      return `<option value="${esc(value)}">${esc(text)}</option>`;
    }).join('');
    select.value = current;
  };
  fill('#statBoard', boards, statBoardId, '全部大板块');
  fill('#statYear', years, statYear, '全部年份');
  fill('#statMonth', months, statMonth, '全部月份');
  fill('#statDay', days, statDay, '全部日期（具体某天）');
  $('#statType').value = statType;
}

function getStatRows() {
  const rows = [];
  db.orders.forEach(order => {
    const date = String(order.date || '');
    if (statYear && date.slice(0, 4) !== statYear) return;
    if (statMonth && date.slice(5, 7) !== statMonth) return;
    if (statDay && date.slice(0, 10) !== statDay) return;
    const total = Number(order.total) || 0;
    const payable = order.payable != null ? Number(order.payable) : total;
    const ratio = total !== 0 ? payable / total : 1;
    (order.items || []).forEach((item, index) => {
      const value = itemValues(item);
      const product = db.products.find(entry => entry.id === item.productId);
      const path = product ? findNodePath(product.boardId) : null;
      const boardId = path ? path.board.id : '';
      if (statBoardId && boardId !== statBoardId) return;
      if (statType !== 'all') {
        const isDelivered = value.type === '确认' && item.deliveryStatus === '交付' && value.paymentStatus === '付款';
        const isUnpaid = value.type === '确认' && item.deliveryStatus === '交付' && value.paymentStatus === '未付款';
        const wanted = statType === 'delivered' ? isDelivered
          : statType === 'unpaid' ? isUnpaid
          : statType === 'return' ? value.type === '退货'
          : statType === 'exchange' ? value.type === '换货'
          : statType === 'replacement' ? value.type === '换新'
          : true;
        if (!wanted) return;
      }
      const amount = value.lineTotal * ratio;
      rows.push({
        orderId: order.id,
        itemIndex: index,
        customer: (order.customer && order.customer.name) || '未填写客户',
        name: item.name || '',
        model: item.model || '',
        qty: value.qty,
        price: value.price,
        amount: Math.round(amount * 100) / 100,
        type: value.type,
        deliveryStatus: item.deliveryStatus,
        paymentStatus: value.paymentStatus,
        date
      });
    });
  });
  return rows;
}

function sumStatAmount(rows, predicate) {
  return Math.round(rows.filter(predicate).reduce((sum, row) => sum + row.amount, 0) * 100) / 100;
}

function buildStatChartData(rows) {
  const definitions = [
    { key: 'inbound', label: '进货', match: () => true },
    { key: 'delivered', label: '卖出', match: row => row.type === '确认' && row.deliveryStatus === '交付' && row.paymentStatus === '付款' },
    { key: 'return', label: '退货', match: row => row.type === '退货' },
    { key: 'exchange', label: '换货', match: row => row.type === '换货' },
    { key: 'replacement', label: '换新', match: row => row.type === '换新' }
  ];
  const metrics = definitions.map(def => {
    const matched = rows.filter(def.match);
    return {
      key: def.key,
      label: def.label,
      qty: Math.round(matched.reduce((sum, row) => sum + Math.abs(row.qty), 0) * 100) / 100,
      amount: Math.round(matched.reduce((sum, row) => sum + Math.abs(row.amount), 0) * 100) / 100,
      signedAmount: Math.round(matched.reduce((sum, row) => sum + row.amount, 0) * 100) / 100
    };
  });
  const totalQty = metrics[0].qty;
  const totalAmount = metrics[0].amount;
  metrics.forEach(metric => {
    metric.qtyPct = totalQty ? Math.round(metric.qty / totalQty * 1000) / 10 : 0;
    metric.amountPct = totalAmount ? Math.round(metric.amount / totalAmount * 1000) / 10 : 0;
  });
  return metrics;
}

function renderStatChart(metrics) {
  const maxQty = Math.max(1, ...metrics.map(metric => Math.abs(metric.qty)));
  $('#statChart').innerHTML = `
    <div class="chart-head"><span>指标</span><span>数量分布</span><span>数量</span><span>数量占比</span><span>金额</span><span>金额占比</span></div>
    ${metrics.map(metric => `
      <div class="chart-row">
        <span>${esc(metric.label)}</span>
        <span class="chart-track"><span class="chart-fill" style="width:${Math.round(Math.abs(metric.qty) / maxQty * 100)}%"></span></span>
        <span>${metric.qty}</span>
        <span>${metric.qtyPct}%</span>
        <span>¥${money(metric.amount)}</span>
        <span>${metric.amountPct}%</span>
      </div>`).join('')}`;
}

function renderStatsPage() {
  populateStatFilters();
  const rows = getStatRows();
  renderStatChart(buildStatChartData(rows));
  const delivered = sumStatAmount(rows, row => row.type === '确认' && row.deliveryStatus === '交付' && row.paymentStatus === '付款');
  const returned = sumStatAmount(rows, row => row.type === '退货');
  const exchange = sumStatAmount(rows, row => row.type === '换货');
  const replacement = sumStatAmount(rows, row => row.type === '换新');
  const paidAmount = sumStatAmount(rows, row => row.paymentStatus === '付款');
  $('#statDeliveredAmount').textContent = '¥' + money(delivered);
  $('#statReturnAmount').textContent = '¥' + money(Math.abs(returned));
  $('#statExchangeAmount').textContent = '¥' + money(Math.abs(exchange));
  $('#statReplacementAmount').textContent = '¥' + money(Math.abs(replacement));
  $('#statPaidAmount').textContent = '¥' + money(paidAmount);
  $('#statRowCount').textContent = rows.length;

  $('#statTable').innerHTML = rows.length
    ? `<div class="stat-row stat-head"><span>客户</span><span>名称</span><span>型号</span><span>类型</span><span>付款</span><span>数量</span><span>单价</span><span>总金额</span></div>` +
      rows.map(row => `
        <div class="stat-row stat-data-row" data-order="${row.orderId}" data-item="${row.itemIndex}" title="点击查看记录">
          <span>${esc(row.customer)}</span>
          <span>${esc(row.name)}</span>
          <span>${esc(row.model || '—')}</span>
          <span>${esc(row.type)}</span>
          <span>${esc(row.paymentStatus)}</span>
          <span>${row.qty}</span>
          <span>¥${money(row.price)}</span>
          <span class="price">¥${money(row.amount)}</span>
        </div>`).join('')
    : '<div class="empty">当前筛选条件下没有统计记录</div>';
}

function buildCustomerSummary(rows) {
  const map = new Map();
  rows.forEach(row => {
    if (!map.has(row.customer)) {
      map.set(row.customer, { customer: row.customer, delivered: 0, returned: 0, exchange: 0, replacement: 0, paid: 0, count: 0 });
    }
    const summary = map.get(row.customer);
    if (row.type === '确认' && row.deliveryStatus === '交付' && row.paymentStatus === '付款') summary.delivered += row.amount;
    if (row.type === '退货') summary.returned += Math.abs(row.amount);
    if (row.type === '换货') summary.exchange += Math.abs(row.amount);
    if (row.type === '换新') summary.replacement += Math.abs(row.amount);
    if (row.paymentStatus === '付款') summary.paid += row.amount;
    summary.count += 1;
  });
  return Array.from(map.values()).map(summary => ({
    '客户': summary.customer,
    '交付金额': Number(summary.delivered.toFixed(2)),
    '退货金额': Number(summary.returned.toFixed(2)),
    '换货金额': Number(summary.exchange.toFixed(2)),
    '换新金额': Number(summary.replacement.toFixed(2)),
    '已收金额': Number(summary.paid.toFixed(2)),
    '记录条数': summary.count
  }));
}

function exportStatsExcel() {
  const rows = getStatRows();
  if (!rows.length) return toast('没有可导出的统计记录');
  if (!window.XLSX) return toast('Excel 组件未加载');
  const detailRows = rows.map(row => ({
    '客户': row.customer,
    '名称': row.name,
    '型号': row.model,
    '类型': row.type,
    '付款': row.paymentStatus,
    '数量': row.qty,
    '单价': Number(row.price),
    '总金额': Number(row.amount)
  }));
  const detailHeader = ['客户', '名称', '型号', '类型', '付款', '数量', '单价', '总金额'];
  const customerRows = buildCustomerSummary(rows);
  const customerHeader = ['客户', '交付金额', '退货金额', '换货金额', '换新金额', '已收金额', '记录条数'];
  const chartRows = buildStatChartData(rows).map(metric => ({
    '指标': metric.label,
    '数量': metric.qty,
    '数量占比': metric.qtyPct + '%',
    '金额': metric.amount,
    '金额占比': metric.amountPct + '%'
  }));
  const chartHeader = ['指标', '数量', '数量占比', '金额', '金额占比'];
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(chartRows, { header: chartHeader }), '图表数据');
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(detailRows, { header: detailHeader }), '统计明细');
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(customerRows, { header: customerHeader }), '客户汇总');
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
    ${(board.children || []).map(sub => `
      <label class="check-line sub"><input type="checkbox" data-rule-sub="${sub.id}" ${rule.boardIds.includes(sub.id) ? 'checked' : ''}> ${esc(sub.name)}（整个二级菜单）</label>
      ${(sub.children || []).map(leaf => `<label class="check-line leaf"><input type="checkbox" data-rule-leaf="${leaf.id}" ${rule.boardIds.includes(leaf.id) ? 'checked' : ''}> ${esc(leaf.name)}</label>`).join('')}
    `).join('')}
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
  $$('[data-filter-board]').forEach(select => select.addEventListener('change', event => handleBoardFilter(event.target.value)));
  document.addEventListener('click', event => {
    const toggle = event.target.closest('[data-filter-toggle]');
    if (toggle) {
      const panel = $(`[data-filter-panel="${toggle.dataset.filterToggle}"]`);
      if (panel) panel.hidden = !panel.hidden;
      return;
    }
    const chip = event.target.closest('[data-filter-tier]');
    if (chip) return toggleFilterTier(chip.dataset.filterTier, chip.dataset.filterId);
    const clear = event.target.closest('[data-clear-tier-filters]');
    if (clear) return clearTierFilters();
  });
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

  $('#sheetItems').addEventListener('click', event => {
    const splitButton = event.target.closest('[data-split]');
    if (splitButton) return splitSheetLine(splitButton.dataset.split);
    const removeButton = event.target.closest('[data-remove-line]');
    if (removeButton) return removeSheetLine(removeButton.dataset.removeLine);
    const option = event.target.closest('.pay-option');
    if (!option) return;
    const field = option.closest('[data-pay-toggle]');
    if (!field) return;
    const line = findSheetLine(field.dataset.payToggle);
    if (!line) return;
    const previous = line.paymentStatus;
    const next = option.dataset.pay;
    if (previous === next) return;
    const product = db.products.find(entry => entry.id === line.productId);
    const unitPrice = product ? Math.round((Number(product.price) || 0) * discountRate(product) * 100) / 100 : 0;
    const delta = Math.round(unitPrice * (Number(line.qty) || 0) * 100) / 100;
    if (next === '付款') sheet.paidAmount = Math.round(((Number(sheet.paidAmount) || 0) + delta) * 100) / 100;
    else sheet.paidAmount = Math.round(((Number(sheet.paidAmount) || 0) - delta) * 100) / 100;
    line.paymentStatus = next;
    saveSheetState();
    updatePayToggle(field, line.paymentStatus);
    const row = field.closest('.sheet-item');
    const badges = row && $('.si-badges', row);
    const center = row && $('.sheet-stamp-center', row);
    const item = sheetItems().find(rowItem => rowItem.id === line.id);
    if (badges && item) badges.innerHTML = itemSmallStampHtml(item, true);
    if (center && item) center.innerHTML = itemStampHtml(item);
    updateSheetTotals();
  });
  $('#sheetItems').addEventListener('input', event => {
    const qtyInput = event.target.closest('[data-line-qty]');
    if (qtyInput) return updateLineQty(qtyInput.dataset.lineQty, qtyInput.value);
    const input = event.target.closest('[data-remark]');
    if (!input) return;
    const line = findSheetLine(input.dataset.remark);
    if (line) {
      line.remark = input.value;
      saveSheetState();
    }
  });
  $('#sheetItems').addEventListener('change', event => {
    const qtyInput = event.target.closest('[data-line-qty]');
    if (qtyInput) {
      updateLineQty(qtyInput.dataset.lineQty, qtyInput.value);
      renderSheet();
      return;
    }
    const typeSelect = event.target.closest('[data-type]');
    if (typeSelect) {
      const line = findSheetLine(typeSelect.dataset.type);
      if (line) {
        line.type = mapLegacyType(typeSelect.value);
        if (line.type !== '确认' && line.deliveryStatus === '交付') line.deliveryStatus = '待发';
        if (!line.deliveryStatus) line.deliveryStatus = '待发';
        saveSheetState();
        renderSheet();
      }
      return;
    }
    const deliverySelect = event.target.closest('[data-delivery]');
    if (deliverySelect) {
      const line = findSheetLine(deliverySelect.dataset.delivery);
      if (line) {
        line.deliveryStatus = mapLegacyDelivery(line.type, deliverySelect.value);
        saveSheetState();
        renderSheet();
      }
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
      sheet.qty[product.id] = { qty: 0 };
      syncSheetLines(product.id);
      db.products = db.products.filter(item => item.id !== product.id);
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
  $('#selectBoardAll').addEventListener('click', toggleSelectAllVisible);
  $('#bulkMove').addEventListener('click', openBulkMove);
  $('#boardTree').addEventListener('click', event => {
    const sub = event.target.closest('[data-subboard]');
    if (sub) {
      const id = sub.dataset.subboard;
      if (activeSubId === id) {
        activeSubId = '';
        activeLeafId = '';
        filterSubId = '';
        filterLeafId = '';
      } else {
        activeSubId = id;
        activeLeafId = '';
        filterSubId = id;
        filterLeafId = '';
        const path = findNodePath(id);
        if (path) filterBoardId = path.board.id;
      }
      renderAll();
      return;
    }
    const leaf = event.target.closest('[data-leafboard]');
    if (leaf) {
      const id = leaf.dataset.leafboard;
      if (activeLeafId === id) {
        activeLeafId = '';
        filterLeafId = '';
      } else {
        activeLeafId = id;
        filterLeafId = id;
        const path = findNodePath(id);
        if (path) {
          filterBoardId = path.board.id;
          filterSubId = path.sub.id;
          activeSubId = path.sub.id;
        }
      }
      renderAll();
      return;
    }
    const addSub = event.target.closest('[data-add-sub]');
    if (addSub) return openSubBoardForm(addSub.dataset.addSub, null);
    const addLeaf = event.target.closest('[data-add-leaf]');
    if (addLeaf) return openLeafBoardForm(addLeaf.dataset.addLeaf, null);
    const manageSub = event.target.closest('[data-manage-sub]');
    if (manageSub) return openSubBoardManager(manageSub.dataset.manageSub);
    const manageLeaf = event.target.closest('[data-manage-leaf]');
    if (manageLeaf) {
      const path = findNodePath(manageLeaf.dataset.manageLeaf);
      return path && path.sub ? openSubBoardManager(path.sub.id) : null;
    }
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
    updateSelectAllButton();
  });
  initDrag();

  $('#saveDiscount').addEventListener('click', () => {
    const percent = Number($('#discountPercent').value);
    if (!isFinite(percent) || percent <= 0 || percent > 100) return toast('折扣率需在 1～100 之间');
    const boardIds = [];
    $$('[data-rule-board]').forEach(input => { if (input.checked) boardIds.push(input.dataset.ruleBoard); });
    $$('[data-rule-sub]').forEach(input => { if (input.checked) boardIds.push(input.dataset.ruleSub); });
    $$('[data-rule-leaf]').forEach(input => { if (input.checked) boardIds.push(input.dataset.ruleLeaf); });
    db.settings.discount = { enabled: $('#discountEnabled').checked, percent, boardIds };
    saveData();
    renderAll();
    toast('折扣设置已保存');
  });

  $('#recordSearch').addEventListener('input', renderRecords);

  $('#statBoard').addEventListener('change', event => { statBoardId = event.target.value; renderStatsPage(); });
  $('#statType').addEventListener('change', event => { statType = event.target.value; renderStatsPage(); });
  $('#statYear').addEventListener('change', event => { statYear = event.target.value; renderStatsPage(); });
  $('#statMonth').addEventListener('change', event => { statMonth = event.target.value; renderStatsPage(); });
  $('#statDay').addEventListener('change', event => { statDay = event.target.value; renderStatsPage(); });
  $('#exportStats').addEventListener('click', exportStatsExcel);
  $('#statTable').addEventListener('click', event => {
    const row = event.target.closest('[data-order]');
    if (row) openRecord(row.dataset.order);
  });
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
