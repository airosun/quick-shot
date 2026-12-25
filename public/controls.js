/* Shared by the host screen (app.js) and the Answer Monitor pop-out, so both always offer the same controls. */
(function () {
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // The buttons that make sense right now: [label, socket event, argument, css class]
  function hostButtons(s) {
    const b = [];
    if (s.phase === 'lobby') b.push(['START GAME', 'start', null, 'primary']);
    if (['ready', 'reveal', 'moved'].includes(s.phase)) b.push(['NEXT', 'next', null, 'primary']);
    if (s.phase === 'winner') b.push(['RUN IT BACK', 'next', null, 'primary'], ['HOME MENU', 'home', null, 'danger']);
    if (s.phase === 'question') {
      if (s.active) b.push(['CORRECT', 'judge', true, 'good'], ['INCORRECT', 'judge', false, 'danger']);
      const c = s.clock;
      if (c && c.deadline) b.push(['PAUSE TIMER', 'timer', 'pause', 'alt']);
      else b.push([c && c.left ? 'RESUME TIMER' : c && c.up ? 'RESTART TIMER' : 'START TIMER', 'timer', 'start', '']);
      b.push(['REVEAL ANSWER', 'reveal', null, 'alt']);
    }
    return b;
  }
  // Fill a container with those buttons; only touches the page when something changed, so a click is never lost.
  function renderButtons(el, s, socket) {
    const list = hostButtons(s), sig = JSON.stringify([s.phaseId, s.active, list]);
    if (el.dataset.sig === sig) return;
    el.dataset.sig = sig; el.innerHTML = '';
    for (const [label, event, arg, cls] of list) {
      const b = document.createElement('button'); b.type = 'button'; b.textContent = label; b.className = cls;
      b.onclick = () => arg === null ? socket.emit(event) : socket.emit(event, arg);
      el.appendChild(b);
    }
  }
  // Current clock as { html, urgent, up, kind } or null.
  function clockFace(s, offset) {
    const c = s.clock; if (!c || s.phase !== 'question') return null;
    const who = c.kind === 'answer' ? (s.players.find(p => p.id === s.active)?.name || 'Player') : '';
    const lead = qsIcon('stopwatch') + (who ? `<span class="clockWho">${esc(who)}</span>` : '');
    if (c.up) return { html: lead + "TIME'S UP!", urgent: true, up: true, kind: c.kind };
    if (!c.deadline) return { html: lead + (c.left ? Math.ceil(c.left / 1000) + 's' : '') + ' paused', urgent: false, up: false, kind: c.kind };
    const left = Math.max(0, Math.ceil((c.deadline - Date.now() - offset) / 1000));
    return { html: lead + left + 's', urgent: left <= 3, up: false, kind: c.kind };
  }
  const seg = (key, now, opts) => `<span class="seg" role="group">${opts.map(([v, label]) => `<button type="button" data-set="${key}" data-val='${JSON.stringify(v)}' aria-pressed="${now === v}">${label}</button>`).join('')}</span>`;
  function optionsHtml(s) {
    const o = s.settings, lobby = s.phase === 'lobby', midGame = !lobby && s.phase !== 'exhausted';
    const row = (icon, title, body, note) => `<div class="optRow"><span class="optName">${qsIcon(icon)} ${title}</span><span class="optBody">${body}${note ? `<small>${note}</small>` : ''}</span></div>`;
    return row('question', 'Multiple choice', seg('mode', o.mode, [['choice', 'On'], ['open', 'Off']]), midGame ? 'Changes with the next game' : o.mode === 'choice' ? 'Adds two 50:50 spaces' : '')
      + row('shuffle', 'Board', seg('board', o.board, [['classic', 'Classic'], ['random', 'Random']]) + (lobby && o.board === 'random' ? '<button type="button" class="alt optShuffle" data-shuffle>Shuffle again</button>' : ''), midGame ? 'Changes with the next game' : '')
      + row('stopwatch', 'Answer timer', seg('answerTimer', o.answerTimer, [[true, 'On'], [false, 'Off']]) + (o.answerTimer ? seg('answerSecs', o.answerSecs, [5, 10, 15, 20, 30].map(n => [n, n + 's'])) : ''))
      + row(o.music ? 'music' : 'musicOff', 'Answering music', seg('music', o.music, [[true, 'On'], [false, 'Off']]));
  }
  function renderOptions(el, s, socket) {
    const html = optionsHtml(s); if (el._html === html) return; el._html = html; el.innerHTML = html;
    el.onclick = e => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.set) socket.emit('settings', { [b.dataset.set]: JSON.parse(b.dataset.val) });
      else if ('shuffle' in b.dataset) socket.emit('shuffleBoard');
    };
  }
  // Multiple-choice list. `out` marks choices a 50:50 removed; `ok` marks the right one when it may be shown.
  function choicesHtml(choices) {
    return choices.map((c, i) => `<div class="choice${c.out ? ' out' : ''}${c.ok ? ' right' : ''}"><b>${'ABCDEF'[i]}</b><span>${esc(c.text)}</span></div>`).join('');
  }
  window.QS = { esc, renderButtons, clockFace, renderOptions, choicesHtml };
})();
