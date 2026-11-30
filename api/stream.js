export default async function handler(req, res) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET');

    const { imdb, type = 'movie', s = 1, e = 1 } = req.query;
    if (!imdb) return res.status(400).json({ error: 'imdb required' });

    // try vidsrc.to scrape for direct stream
    try {
        const srcUrl = type === 'tv'
            ? `https://vidsrc.to/embed/tv/${imdb}/${s}/${e}`
            : `https://vidsrc.to/embed/movie/${imdb}`;

        const r = await fetch(srcUrl, {
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
                'Referer': 'https://vidsrc.to'
            }
        });

        const html = await r.text();

        // extract m3u8 or mp4 from the page source
        const m3u8 = html.match(/https?:\/\/[^\s"']+\.m3u8[^\s"']*/)?.[0];
        const mp4  = html.match(/https?:\/\/[^\s"']+\.mp4[^\s"']*/)?.[0];

        if (m3u8) return res.status(200).json({ type: 'video', url: m3u8, source: 'vidsrc.to' });
        if (mp4)  return res.status(200).json({ type: 'video', url: mp4,  source: 'vidsrc.to' });
    } catch (err) {
        console.warn('vidsrc.to scrape failed:', err.message);
    }

    // try superembed
    try {
        const superUrl = type === 'tv'
            ? `https://multiembed.mov/?video_id=${imdb}&tmdb=1&s=${s}&e=${e}`
            : `https://multiembed.mov/?video_id=${imdb}&tmdb=0`;

        const r = await fetch(superUrl, {
            headers: { 'User-Agent': 'Mozilla/5.0' },
            redirect: 'follow'
        });

        const html = await r.text();
        const m3u8 = html.match(/https?:\/\/[^\s"']+\.m3u8[^\s"']*/)?.[0];
        const mp4  = html.match(/https?:\/\/[^\s"']+\.mp4[^\s"']*/)?.[0];

        if (m3u8) return res.status(200).json({ type: 'video', url: m3u8, source: 'multiembed' });
        if (mp4)  return res.status(200).json({ type: 'video', url: mp4,  source: 'multiembed' });
    } catch (err) {
        console.warn('multiembed scrape failed:', err.message);
    }

    // fallback embed
    const embedUrl = type === 'tv'
        ? `https://vidsrc.me/embed/tv?imdb=${imdb}&season=${s}&episode=${e}`
        : `https://vidsrc.me/embed/movie?imdb=${imdb}`;

    return res.status(200).json({
        type: 'embed',
        url: embedUrl,
        source: 'vidsrc'
    });
}
