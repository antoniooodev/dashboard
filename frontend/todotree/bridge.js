/* =====================================================================
   FORMA: the dashboard keeps the trees. This part runs inside ToDoTree, just
   before it starts. Each project is a tree and each task is a node; the other
   trees belong to the reader alone.
   ===================================================================== */
const forma = window.forma;
let formaExtras = forma.first.extras, formaWaiting = null, formaSaves = 0;
const formaKind = id => (formaExtras[id] || {}).kind || 'own';     // 'project', 'task' or 'own'

STYLES.push('forma'); STYLE_NAMES.forma = 'Forma';
$('#styleSel').prepend(new Option('Forma', 'forma'));
$('#styleSw').insertAdjacentHTML('afterbegin', '<button type="button" data-s="forma" aria-pressed="false"><i aria-hidden="true"></i><span><b>Forma</b><small>The look of the dashboard</small></span></button>');
localStorage.setItem(KEY, JSON.stringify(forma.first.data));
onlyOpen = forma.first.onlyOpen;

// A branch keeps the color of its project, until the reader gives it another
const formaIndex = index;
index = () => {
  formaIndex();
  for (const { root } of data.trees) if (root.color) (function paint(n, color) {
    const own = n.color || color; colorOf.set(n.id, own); n.children.forEach(k => paint(k, own));
  })(root, root.color);
};

// What the dashboard knows about a node, under its own data
const formaUpdate = updateNode;
updateNode = (el, n) => {
  formaUpdate(el, n);
  const x = formaExtras[n.id] || {}, key = JSON.stringify(x);
  if (el._forma === key) return;
  el._forma = key; el._sz = null;
  el.dataset.kind = x.kind || 'own'; el.dataset.state = x.state || '';
  el.classList.toggle('locked', !!x.locked);
  const old = el.querySelector('.forma-chips'); if (old) old.remove();
  if (!x.chips || !x.chips.length) return;
  const row = document.createElement('div'); row.className = 'forma-chips'; row.setAttribute('aria-hidden', 'true');
  for (const c of x.chips) {
    const b = document.createElement('span'); b.className = 'fchip'; b.dataset.k = c.kind; if (c.title) b.title = c.title;
    if (c.icon) b.innerHTML = '<svg class="ic"><use href="#i-' + c.icon + '"/></svg>';
    b.append(c.text); row.append(' ', b);
  }
  el.querySelector('.body').append(row);
};

// The board opens large enough to read: when the trees do not fit, around the current one. Fit shows them all
const formaReadable = 0.72;
let formaWhole = false;
const formaTarget = fitTarget;
fitTarget = list => {
  const all = formaTarget(list), root = tgt[(tree() || { root: {} }).root.id];
  if (list || formaWhole || !all || !root || all.k >= formaReadable) return all;
  const k = formaReadable, a = freeArea(), boxes = order.map(n => tgt[n.id]);
  // What is larger than the screen fills it, without empty space beyond its edges
  const place = (wanted, from, to, start, end) =>
    (to - from) * k <= end - start ? null : Math.max(end - to * k, Math.min(start - from * k, wanted));
  const x0 = Math.min(...boxes.map(b => b.x)), x1 = Math.max(...boxes.map(b => b.x + b.w));
  const x = place((a.left + a.right) / 2 - (root.x + root.w / 2) * k, x0, x1, a.left, a.right);
  const y = place(a.top - root.y * k, Math.min(...boxes.map(b => b.y)), Math.max(...boxes.map(b => b.y + b.h)), a.top, a.bottom);
  return { k, x: x ?? (a.left + a.right - (x0 + x1) * k) / 2, y: y ?? a.top - Math.min(...boxes.map(b => b.y)) * k };
};
const formaFit = fitNow;
fitNow = () => { formaWhole = true; formaFit(); };

// A node of the dashboard opens there: details, comments, files and hours
const formaOpen = id => forma.send({ open: id, kind: formaKind(id) });
tb.querySelector('.row').insertAdjacentHTML('beforeend', '<button class="tbi forma-open" aria-label="Open in the dashboard" data-tip="Open in the dashboard"><svg class="ic" aria-hidden="true"><use href="#i-ext"/></svg></button>');
tb.querySelector('.forma-open').onclick = e => { e.stopPropagation(); if (selected) formaOpen(selected); };
card.querySelector('.cfoot').insertAdjacentHTML('afterbegin', '<button class="btn" id="c-forma">Comments, files and hours</button>');
$('#c-forma').onclick = () => { const id = cardId; closeCard(); if (id) formaOpen(id); };
const formaToolbar = updateToolbar;
updateToolbar = () => { formaToolbar(); tb.dataset.kind = selected ? formaKind(selected) : ''; };
const formaCard = openCard;
openCard = id => { if (formaKind(id) === 'project') return formaOpen(id); formaCard(id); card.dataset.kind = formaKind(id); };
const formaEdit = startEdit;
startEdit = (id, isNew) => (formaKind(id) === 'project' ? formaOpen(id) : formaEdit(id, isNew));

// Projects and tasks do not leave the dashboard from here
const formaDelete = delNodes;
delNodes = ids => {
  const rest = ids.filter(id => formaKind(id) !== 'project');
  if (rest.length < ids.length) toast('A project closes from its own page');
  if (rest.length) formaDelete(rest);
};
const formaDelTree = delTree;
delTree = () => (formaKind(tree().root.id) === 'project' ? toast('A project closes from its own page') : formaDelTree());
$('#delTree').onclick = delTree;
const formaDetach = detachNodes;
detachNodes = ids => {
  const own = ids.filter(id => formaKind(id) === 'own');
  if (own.length < ids.length) return toast('A task stays in its project');
  formaDetach(own);
};
const formaReparent = reparent;
reparent = (id, tid) => {
  const inProject = formaKind(tree_(tid)) === 'project';
  if (formaKind(id) === 'project') return toast('A project keeps a tree of its own');
  if (!inProject && [...idsOf(byId.get(id))].some(k => formaKind(k) === 'task')) return toast('A task stays in its project');
  formaReparent(id, tid);
};
const tree_ = id => { const t = data.trees.find(x => x.id === treeIdOf.get(id)); return t ? t.root.id : ''; };

// Every save goes to the dashboard, with a count when the trees have changed
const formaSave = save;
save = () => {
  // A title or a card is one change, sent when it closes
  if (editing != null || cardId) { clearTimeout(saveT); saveT = setTimeout(save, 500); return; }
  const before = baseHash;
  formaSave();
  const changed = baseHash !== before;
  if (changed) { formaSaves++; formaWaiting = null; }      // what was on its way does not know this change yet
  const { trees, templates, current, focus, numbers, all, style, view: v } = data;
  forma.send({ saved: { trees, templates, current, focus, numbers, all, style, view: v, onlyOpen }, changed, count: formaSaves });
};
$('#onlyOpen').addEventListener('change', () => scheduleSave());

// News from the dashboard wait until the reader stops
function formaAdopt() {
  const m = formaWaiting;
  if (!m || !idle() || dragging || contentHash() !== baseHash) return;
  formaWaiting = null;
  if (m.count !== formaSaves) return;
  formaExtras = m.extras;
  if (m.trees) {
    const next = normalize({ ...data, trees: m.trees, templates: m.templates });
    data.trees = next.trees; data.templates = next.templates; data.current = next.current; data.focus = next.focus;
    if (!m.own) { hist.length = 0; redoStack.length = 0; }  // going back would undo the work of others
    baseHash = contentHash();
    forma.send({ trees: data.trees });
  }
  render();
}
setInterval(formaAdopt, 400);
forma.receive = m => {
  if (m.news) { formaWaiting = m.news; formaAdopt(); }
  if (m.theme && m.theme !== data.theme) { data.theme = m.theme; applyLook(); }
  if (m.tell) toast(m.tell);
  if (m.show && byId.has(m.show)) { revealNode(m.show); centerOn(m.show); }
};
$('#reorder').addEventListener('click', () => forma.send({ tidy: true }));
// The first state of the board, once it is on the page
setTimeout(() => forma.send({ trees: data.trees }));
