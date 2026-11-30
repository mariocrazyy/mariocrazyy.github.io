export default async function handler(req, res) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET');

    const { imdb, type = 'movie', s = 1, e = 1 } = req.query;
    if (!imdb) return res.status(400).json({ error: 'imdb required' });

    const sources = type === 'tv'
        ? [
            `https://vidsrc.me/embed/tv?imdb=${imdb}&season=${s}&episode=${e}`,
            `https://vidsrc.to/embed/tv/${imdb}/${s}/${e}`
          ]
        : [
            `https://vidsrc.me/embed/movie?imdb=${imdb}`,
            `https://vidsrc.to/embed/movie/${imdb}`
          ];

    try {
        const directUrl = type === 'tv'
            ? `https://multiembed.mov/directstream.php?video_id=${imdb}&s=${s}&e=${e}`
            : `https://multiembed.mov/directstream.php?video_id=${imdb}`;

        const r = await fetch(directUrl, {
            headers: { 'User-Agent': 'Mozilla/5.0' },
            redirect: 'follow'
        });

        if (r.ok && r.url && r.url !== directUrl) {
            const contentType = r.headers.get('content-type') || '';
            if (contentType.includes('video') || r.url.includes('.mp4') || r.url.includes('.m3u8')) {
                return res.status(200).json({
                    type: 'video',
                    url: r.url,
                    source: 'multiembed'
                });
            }
        }
    } catch (err) {
        console.warn('direct stream failed:', err.message);
    }

    return res.status(200).json({
        type: 'embed',
        url: sources[0],
        source: 'vidsrc'
    });
}
