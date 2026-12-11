// Shaza: favorites.html (Service 3)
//   GET    /api/favorites              -> one card per saved stop, next 3 departures, delay / cancellation badges
//   GET    /api/favorites/search?q=    -> "Save" or "Saved ✓"
//   POST   /api/favorites {stopId}     -> 201, 409 already saved, 404 stop gone
//   DELETE /api/favorites/{stopId}     -> 204 (with a confirm step)
// Everything from the API is shown with textContent (never innerHTML).
(() => {
  const $ = id => document.getElementById(id);
  const message = $('message');
  function el(tag, text, className) { const e = document.createElement(tag); if (text !== undefined) e.textContent = text; if (className) e.className = className; return e; }
  function friendly(err) {
    if (err.status === 409) return 'Already in your favorites.';
    if (err.status === 404 && err.code === 'STOP_NOT_FOUND') return 'This stop is no longer available.';
    return err.message;
  }

  let timer;
  async function load() {
    clearTimeout(timer);
    try {
      const data = await apiRequest('/api/favorites');
      renderNotices(data.announcements);
      renderCards(data.favorites);
      $('fav-status').textContent = data.favorites.length ? `Updated ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · refreshes every minute` : '';
      timer = setTimeout(load, 60000);
    } catch (err) { message.textContent = friendly(err); }
  }

  function renderNotices(list) {
    const box = $('fav-notices'); box.replaceChildren();
    list.forEach(a => {
      const row = el('div', undefined, 'notice ' + a.type);
      row.append(el('span', a.type, 'badge ' + a.type), el('span', a.message)); box.append(row);
    });
  }

  function renderCards(favorites) {
    const cards = $('fav-cards');
    if (!favorites.length) {
      cards.replaceChildren(el('p', 'You have no favorite stops yet. Search for a stop above and press Save.', 'muted'));
      showStopsMap('map', []);
      return;
    }
    cards.replaceChildren(...favorites.map(card));
    showStopsMap('map', favorites.filter(f => f.available));
  }

  function card(f) {
    const box = el('section', undefined, 'fav-card'), title = el('h2', f.name + ' ');
    if (!f.available) title.append(el('span', 'no longer available', 'badge cancellation'));
    f.announcements?.forEach(a => title.append(el('span', a.type, 'badge ' + a.type)));
    box.append(title);
    f.announcements?.forEach(a => box.append(el('p', a.message, 'muted')));
    if (f.available) {
      const list = el('ul', undefined, 'next-list');
      if (!f.departures.length) list.append(el('li', 'No more departures today.', 'muted'));
      f.departures.forEach(d => {
        const li = el('li'); li.append(el('span', `${d.routeName} · ${d.time}`), el('b', d.minutesAway === 0 ? 'now' : `in ${d.minutesAway} min`));
        list.append(li);
      });
      box.append(list);
    }
    box.append(removeControls(f));
    return box;
  }

  // Two-step remove: "Remove" -> "Yes, remove" / "Cancel". No browser confirm() pop-up.
  function removeControls(f) {
    const actions = el('div', undefined, 'actions'), remove = el('button', 'Remove', 'secondary small');
    remove.type = 'button';
    remove.addEventListener('click', () => {
      const yes = el('button', 'Yes, remove', 'danger small'), no = el('button', 'Cancel', 'secondary small');
      yes.type = no.type = 'button';
      no.addEventListener('click', () => actions.replaceChildren(remove));
      yes.addEventListener('click', async () => {
        yes.disabled = true;
        try {
          await apiRequest('/api/favorites/' + encodeURIComponent(f.stopId), { method: 'DELETE' });
          message.textContent = `${f.name} removed from your favorites.`;
          await load(); refreshSearch();
        } catch (err) { yes.disabled = false; message.textContent = err.status === 404 ? 'This stop was already removed.' : friendly(err); load(); }
      });
      actions.replaceChildren(el('span', `Remove ${f.name}?`), yes, no);
    });
    actions.append(remove);
    return actions;
  }

  async function save(stop, button) {
    button.disabled = true;
    try {
      await apiRequest('/api/favorites', { method: 'POST', body: { stopId: stop.stopId } });
      message.textContent = `${stop.name} saved to your favorites.`;
      button.textContent = 'Saved ✓';
      await load();
    } catch (err) {
      message.textContent = friendly(err);
      if (err.status === 409) button.textContent = 'Saved ✓'; else button.disabled = false;
    }
  }

  let lastQuery = '';
  async function search(e) {
    e?.preventDefault();
    const q = $('fav-q').value.trim(), results = $('fav-results');
    if (!q) { results.replaceChildren(); message.textContent = 'Type part of a stop name.'; return; }
    lastQuery = q; message.textContent = '';
    try {
      const stops = await apiRequest('/api/favorites/search?' + new URLSearchParams({ q }));
      if (!stops.length) { results.replaceChildren(el('li', 'No stops match your search.', 'muted')); return; }
      results.replaceChildren(...stops.map(s => {
        const li = el('li'), button = el('button', s.saved ? 'Saved ✓' : 'Save', 'small');
        button.type = 'button'; button.disabled = s.saved;
        button.addEventListener('click', () => save(s, button));
        li.append(el('span', s.name), button); return li;
      }));
    } catch (err) { message.textContent = friendly(err); }
  }
  function refreshSearch() { if (lastQuery) search(); }

  document.addEventListener('DOMContentLoaded', () => {
    if (!sessionStorage.getItem('token')) { location.assign('login.html'); return; } // api.js also sends 401s to login
    $('fav-search').addEventListener('submit', search);
    load();
  });
})();
