// Shaza: Security monitor page (admins only).
//   GET /api/admin/monitor              -> alert banner, counters, failed logins by IP and by (masked) account
//   GET /api/admin/audit-logs?day=      -> admin changes of one day
// Everything from the API is shown with textContent (never innerHTML).
(() => {
  const $ = id => document.getElementById(id);
  const message = $('message');
  function el(tag, text, className) { const e = document.createElement(tag); if (text !== undefined) e.textContent = text; if (className) e.className = className; return e; }
  function row(...cells) { const tr = el('tr'); cells.forEach(c => tr.append(c instanceof Node ? (() => { const td = el('td'); td.append(c); return td; })() : el('td', String(c)))); return tr; }
  function empty(body, cols, text) { const tr = el('tr'), td = el('td', text, 'muted'); td.colSpan = cols; tr.append(td); body.replaceChildren(tr); }

  let timer;
  async function refresh() {
    clearTimeout(timer);
    try {
      const d = await apiRequest('/api/admin/monitor');
      $('mon-alerts').replaceChildren(...d.alerts.map(a => el('div', '⚠ ' + a.message, 'alert ' + a.level)));
      $('t-failed').textContent = d.failedLogins; $('t-locked').textContent = d.lockedSubjects; $('t-changes').textContent = d.adminChangesToday;
      if (d.topIps.length) $('mon-ips').replaceChildren(...d.topIps.map(i => row(i.ip, i.failures, el('span', i.locked ? 'blocked' : 'watching', 'badge ' + (i.locked ? 'cancellation' : 'scheduled')))));
      else empty($('mon-ips'), 3, 'No failed logins in the last 15 minutes.');
      if (d.targetedAccounts.length) $('mon-accounts').replaceChildren(...d.targetedAccounts.map(a => row(a.account, a.failures)));
      else empty($('mon-accounts'), 2, 'None.');
      $('mon-updated').textContent = 'Updated ' + new Date(d.generatedAt).toLocaleTimeString();
      timer = setTimeout(refresh, 30000);
    } catch (err) { message.textContent = err.message; }
  }

  async function showAudit(e) {
    e?.preventDefault();
    try {
      const d = await apiRequest('/api/admin/audit-logs?' + new URLSearchParams({ day: $('audit-day').value }));
      if (!d.items.length) { empty($('mon-audit'), 4, 'No admin changes on this day.'); return; }
      $('mon-audit').replaceChildren(...d.items.map(i => row(i.timestamp.slice(11, 19), i.userId, i.action, i.resource)));
    } catch (err) { message.textContent = err.message; }
  }

  document.addEventListener('DOMContentLoaded', async () => {
    if (!sessionStorage.getItem('token')) { location.assign('login.html'); return; }
    try {
      const user = await apiRequest('/api/auth/me');
      if (user.role !== 'admin') throw new Error('Only administrators can see the security monitor.');
      message.textContent = ''; $('mon-content').hidden = false;
      $('audit-day').value = new Date().toISOString().slice(0, 10);
      $('audit-form').addEventListener('submit', showAudit);
      await refresh(); await showAudit();
    } catch (err) { message.textContent = err.message; }
  });
})();
