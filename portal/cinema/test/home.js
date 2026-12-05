// Same public client key app.js already uses.
const TMDB_KEY = '72a4d3f43b6f0c1453951bb8e831d70e';
const API = 'https://api.themoviedb.org/3';
const IMG = 'https://image.tmdb.org/t/p';
const HERO_COUNT = 8;
const HERO_MS = 8000;

const feeds = {
    home: { path: '/trending/all/week', type: null, title: 'Trending this week' },
    movies: { path: '/discover/movie?sort_by=popularity.desc', type: 'movie', title: 'Popular movies' },
    series: { path: '/discover/tv?sort_by=popularity.desc', type: 'tv', title: 'Popular series' },
    anime: {
        path: '/discover/tv?with_genres=16&with_original_language=ja&sort_by=popularity.desc',
        type: 'tv',
        title: 'Popular anime'
    }
};

const $ = id => document.getElementById(id);

let heroItems = [];
let heroIndex = 0;
let heroTimer = null;

function setStatus(message) {
    const status = $('homeStatus');
    if (status) status.textContent = message;
}

async function tmdb(path) {
    const separator = path.includes('?') ? '&' : '?';
    const response = await fetch(`${API}${path}${separator}api_key=${TMDB_KEY}`);
    if (!response.ok) throw new Error(`TMDB returned HTTP ${response.status}`);
    return response.json();
}

function normalize(results, type) {
    return (results || [])
        .map(item => ({ ...item, media_type: item.media_type || type }))
        .filter(item => (item.media_type === 'movie' || item.media_type === 'tv') && item.poster_path);
}

function titleOf(item) {
    return item.title || item.name || 'Untitled';
}

function yearOf(item) {
    return (item.release_date || item.first_air_date || '').slice(0, 4);
}

function waitFor(test, timeoutMs) {
    return new Promise(resolve => {
        const started = Date.now();
        const timer = setInterval(() => {
            if (test()) { clearInterval(timer); resolve(true); }
            else if (Date.now() - started > timeoutMs) { clearInterval(timer); resolve(false); }
        }, 100);
    });
}

async function play(item) {
    const room = $('roomScreen');
    if (room.classList.contains('hidden')) {
        $('createRoomBtn').click();
        const entered = await waitFor(() => !room.classList.contains('hidden'), 6000);
        if (!entered) { setStatus('Could not open a room. Create one with the button on the right, then pick the title.'); return; }
        // listenRoom() loads asynchronously after the screen switch.
        await new Promise(resolve => setTimeout(resolve, 600));
    }
    if (typeof window.mwSelectTitle !== 'function') {
        setStatus('app.js does not expose mwSelectTitle yet. Add the one-line export from the notes.');
        return;
    }
    window.mwSelectTitle(item);
}

function showHero(index) {
    const item = heroItems[index];
    if (!item) return;
    heroIndex = index;

    $('heroBg').style.backgroundImage = `url(${IMG}/original${item.backdrop_path})`;
    $('heroTitle').textContent = titleOf(item);
    $('heroText').textContent = item.overview || '';

    const meta = $('heroMeta');
    meta.replaceChildren();
    [
        item.vote_average ? `★ ${item.vote_average.toFixed(1)}` : '',
        yearOf(item),
        item.media_type === 'tv' ? 'Series' : 'Movie'
    ].filter(Boolean).forEach(text => {
        const span = document.createElement('span');
        span.textContent = text;
        meta.appendChild(span);
    });

    $('heroPlay').onclick = () => play(item);
    $('heroDots').querySelectorAll('.dot').forEach((dot, i) => dot.classList.toggle('on', i === index));
}

function startHeroTimer() {
    clearInterval(heroTimer);
    heroTimer = setInterval(() => showHero((heroIndex + 1) % heroItems.length), HERO_MS);
}

function renderHero(items) {
    heroItems = items.filter(item => item.backdrop_path).slice(0, HERO_COUNT);
    const dots = $('heroDots');
    dots.replaceChildren();
    if (!heroItems.length) return;
    heroItems.forEach((item, i) => {
        const dot = document.createElement('button');
        dot.type = 'button';
        dot.className = 'dot';
        dot.setAttribute('aria-label', `Show ${titleOf(item)}`);
        dot.addEventListener('click', () => { showHero(i); startHeroTimer(); });
        dots.appendChild(dot);
    });
    showHero(0);
    startHeroTimer();
}

function renderRow(items) {
    const row = $('row');
    row.replaceChildren();
    items.forEach(item => {
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'card';
        card.title = titleOf(item);
        const image = document.createElement('img');
        image.src = `${IMG}/w342${item.poster_path}`;
        image.alt = titleOf(item);
        image.loading = 'lazy';
        card.appendChild(image);
        card.addEventListener('click', () => play(item));
        row.appendChild(card);
    });
}

function renderTop10(items) {
    const list = $('top10');
    list.replaceChildren();
    items.slice(0, 10).forEach((item, i) => {
        const entry = document.createElement('li');
        const rank = document.createElement('b');
        rank.textContent = String(i + 1);
        const image = document.createElement('img');
        image.src = `${IMG}/w92${item.poster_path}`;
        image.alt = '';
        const name = document.createElement('span');
        name.textContent = titleOf(item);
        entry.append(rank, image, name);
        entry.addEventListener('click', () => play(item));
        list.appendChild(entry);
    });
}

async function loadFeed(key) {
    const feed = feeds[key];
    if (!feed) return;
    document.querySelectorAll('[data-feed]').forEach(tab => {
        tab.classList.toggle('active', tab.dataset.feed === key);
    });
    $('rowTitle').textContent = feed.title;
    setStatus('');
    try {
        const data = await tmdb(feed.path);
        const items = normalize(data.results, feed.type);
        renderHero(items);
        renderRow(items);
    } catch (error) {
        console.error('Could not load feed:', error);
        setStatus('Could not load titles. Check your connection and try again.');
    }
}

async function loadChart(range) {
    document.querySelectorAll('[data-chart]').forEach(tab => {
        tab.classList.toggle('active', tab.dataset.chart === range);
    });
    try {
        const data = await tmdb(`/trending/all/${range}`);
        renderTop10(normalize(data.results, null));
    } catch (error) {
        console.error('Could not load top 10:', error);
        setStatus('Could not load the top 10.');
    }
}

document.querySelectorAll('[data-feed]').forEach(tab => {
    tab.addEventListener('click', () => loadFeed(tab.dataset.feed));
});
document.querySelectorAll('[data-chart]').forEach(tab => {
    tab.addEventListener('click', () => loadChart(tab.dataset.chart));
});
$('rowPrev')?.addEventListener('click', () => {
    $('row').scrollBy({ left: -$('row').clientWidth * 0.8, behavior: 'smooth' });
});
$('rowNext')?.addEventListener('click', () => {
    $('row').scrollBy({ left: $('row').clientWidth * 0.8, behavior: 'smooth' });
});

loadFeed('home');
loadChart('day');
