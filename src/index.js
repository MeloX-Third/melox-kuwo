/* SPDX-License-Identifier: GPL-3.0-only */
(() => {
  const searchOrigin = 'https://search.kuwo.cn';
  const musicOrigin = 'https://antiserver.kuwo.cn';
  const mobileOrigin = 'https://m.kuwo.cn';
  const mediaHosts = new Set(['sycdn.kuwo.cn', 'other.web.ra01.sycdn.kuwo.cn', 'antiserver.kuwo.cn']);
  const entities = { nbsp: ' ', amp: '&', apos: "'", quot: '"', lt: '<', gt: '>' };

  function songId(value) {
    const raw = (typeof value === 'string' || Number.isSafeInteger(value)) ? String(value) : '';
    const id = raw.replace(/^MUSIC_/, '');
    return /^[1-9][0-9]{0,19}$/.test(id) ? id : null;
  }

  function text(value) {
    return typeof value === 'string' ? value.replace(/&(nbsp|amp|apos|quot|lt|gt);/g, (_, key) => entities[key]).trim() : '';
  }

  // The legacy search endpoint returns both standard JSON and single-quoted strings.
  function parsePayload(raw) {
    try { return JSON.parse(raw); } catch (_) { /* Normalize the legacy strings below. */ }
    let quote = '';
    let normalized = '';
    for (let index = 0; index < raw.length; index++) {
      const char = raw[index];
      if (!quote) {
        if (char === '"' || char === "'") quote = char;
        normalized += quote ? '"' : char;
      } else if (char === '\\') {
        const next = raw[++index];
        normalized += quote === "'" && next === "'" ? "'" : '\\' + next;
      } else if (char === quote) {
        quote = '';
        normalized += '"';
      } else {
        normalized += char === '"' ? '\\"' : char;
      }
    }
    try { return JSON.parse(normalized); } catch (_) { throw { code: 'NETWORK_REQUEST_FAILED' }; }
  }

  async function request(host, origin, path, params) {
    const query = Object.entries(params).map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`).join('&');
    const response = await host.http.request({
      url: `${origin}${path}?${query}`,
      headers: { Accept: 'application/json, text/plain', Referer: 'https://www.kuwo.cn/' },
    });
    if (response.status === 429) throw { code: 'RATE_LIMITED' };
    if (response.status < 200 || response.status >= 300) throw { code: 'NETWORK_REQUEST_FAILED' };
    return parsePayload(response.body);
  }

  function qualityHint(row) {
    const ranks = { standard: 0, high: 1, lossless: 2 };
    let best;
    function consider(format, rawBitrate) {
      const bitrate = Number(rawBitrate);
      const valid = Number.isInteger(bitrate) && bitrate > 0 && bitrate <= 2147483647;
      if (!format && !valid) return;
      const bestBitrate = valid ? (bitrate < 10000 ? bitrate * 1000 : bitrate) : undefined;
      const bestQuality = /flac|lossless/i.test(format) || bestBitrate >= 900000
        ? 'lossless' : bestBitrate >= 256000 ? 'high' : 'standard';
      if (!best || ranks[bestQuality] > ranks[best.bestQuality] ||
          (bestQuality === best.bestQuality && (bestBitrate ?? 0) > (best.bestBitrate ?? 0))) {
        best = { bestQuality, ...(bestBitrate ? { bestBitrate } : {}) };
      }
    }
    const info = [row.N_MINFO, row.MINFO, row.n_minfo].map(text).find(Boolean) ?? '';
    for (const entry of info.split(';')) {
      const fields = Object.fromEntries(entry.split(',').flatMap(field => {
        const colon = field.indexOf(':');
        return colon > 0 ? [[field.slice(0, colon).trim().toLowerCase(), field.slice(colon + 1).trim()]] : [];
      }));
      if (fields.bitrate || fields.br || /flac|lossless/i.test(fields.format ?? '')) {
        consider(fields.format ?? '', fields.bitrate || fields.br);
      }
    }
    if (!best) consider(text(row.FORMAT), Number(row.BITRATE) > 0 ? row.BITRATE : row.bitrate);
    return best;
  }

  function mapTrack(row) {
    const id = songId(row?.DC_TARGETID) ?? songId(row?.MUSICRID);
    if (!id) return null;
    const album = text(row.ALBUM);
    const albumId = songId(row.ALBUMID);
    const durationMs = Math.round(Number(row.DURATION) * 1000);
    const artists = text(row.ARTIST).split(/\s*[、/&,;；]\s*/).filter(Boolean).slice(0, 32);
    const artwork = text(row.web_albumpic_short);
    return {
      id,
      title: (text(row.NAME) || '未知歌曲').slice(0, 1024),
      artists: (artists.length ? artists : ['未知歌手']).map(name => ({ name: name.slice(0, 512) })),
      ...(album ? { album: { name: album.slice(0, 1024), ...(albumId ? { id: albumId } : {}) } } : {}),
      ...qualityHint(row),
      ...(durationMs > 0 && durationMs <= 86400000 ? { durationMs } : {}),
      ...(/^(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_.-]+\.(?:jpg|png|webp)$/i.test(artwork) ? { artworkUrl: coverUrl(artwork) } : {}),
    };
  }

  function coverUrl(trackArtwork) {
    const match = /^([0-9]{2,4})\/(.+)$/.exec(trackArtwork);
    return `https://img1.kuwo.cn/star/albumcover/${match && Number(match[1]) < 300 ? `300/${match[2]}` : trackArtwork}`;
  }

  function mediaUrl(value) {
    if (typeof value !== 'string') return null;
    const match = /^https?:\/\/([a-z0-9.-]+)\/[^\s\\#]+$/i.exec(value);
    if (!match || !mediaHosts.has(match[1].toLowerCase())) return null;
    return value.replace(/^https?:/i, 'https:');
  }

  async function privateList(host, url, keys) {
    if (!host.account) throw {code:'LOGIN_REQUIRED'};
    const response=await host.http.request({url:url+'&uid={{auth.uid}}&loginUid={{auth.uid}}&loginSid={{var.sid}}&plat=ar&prod=kwplayer_ar',
      headers:{Accept:'application/json'},credential:'active',bindings:[{name:'sid',op:'url_encode',input:'{{auth.loginSid}}'}]});
    if ([401,403].includes(response.status)) throw {code:'LOGIN_REQUIRED'};
    if (response.status===429) throw {code:'RATE_LIMITED'};
    if (response.status!==200) throw {code:'NETWORK_REQUEST_FAILED'};
    const root=parsePayload(response.body);
    if ([401,403].includes(Number(root.code)) || root.result==='failed') throw {code:'LOGIN_REQUIRED'};
    for (const parent of [root,root.data,root.result]) {
      const rows=keys.map(k=>parent?.[k]).find(Array.isArray);
      if (rows) return {rows,root};
    }
    throw {code:'NETWORK_REQUEST_FAILED'};
  }
  async function collections(host) {
    const {rows,root}=await privateList(host,'https://nplserver.kuwo.cn/pl.svc?op=getlistbyuid&newver=3&bigid=1',['data','playlist','playlists','pl','list']);
    const items=rows.map(row=>{
      const id=songId(row?.id ?? row?.pid ?? row?.playlistid ?? row?.sourceid ?? row?.listid);
      if (!id) return null;
      const title=text(row.name ?? row.title ?? row.listname ?? row.playlistname).slice(0,512)||'酷我歌单';
      const count=Number(row.songnum ?? row.songcount ?? row.count);
      return {id,title,...(Number.isSafeInteger(count) && count>=0 && count<=2147483647 ? {trackCount:count} : {})};
    }).filter(Boolean);
    return {items,root};
  }
  const windowOf=(items,page,pageSize)=>({items:items.slice((page-1)*pageSize,page*pageSize),page,pageSize,total:items.length,hasMore:page*pageSize<items.length});
  async function library(page,size,host) { return windowOf((await collections(host)).items,page,size); }
  async function profile(host) {
    if (!host.account) return null;
    const {root}=await collections(host);
    const id=songId(root.uid ?? root.userId ?? root.data?.uid ?? host.account.accountId);
    if (!id || host.account.accountId && id!==host.account.accountId) throw {code:'LOGIN_REQUIRED'};
    return {id,displayName:text(root.nickname ?? root.username).slice(0,120)||'酷我音乐用户'};
  }
  async function playlistDetail(id,page,pageSize,host) {
    if (!songId(id)) throw {code:'NOT_FOUND'};
    const summary=(await collections(host)).items.find(it=>it.id===id);
    if (!summary) throw {code:'NOT_FOUND'};
    const {rows,root}=await privateList(host,`https://mobilist.kuwo.cn/list.s?user={{auth.uid}}&type=songlist&id=${id}&pn=${page-1}&rn=${pageSize}&corp=kuwo&newver=3&hasmv=1&hasinner=1&apiv=0&isnew=2&newcate=1&isvip=0`,['musiclist','abslist','songlist','list','data']);
    const items=rows.slice(0,pageSize).map(r=>r && mapTrack({...r,DC_TARGETID:r.rid??r.musicrid??r.DC_TARGETID??r.id,
      NAME:r.name??r.songname??r.title??r.musicname??r.NAME,ARTIST:r.artist??r.artistname??r.singer??r.singername??r.ARTIST,
      ALBUM:r.album??r.albumname??r.ALBUM,DURATION:r.duration??r.song_duration??r.DURATION})).filter(Boolean);
    const total=Number(root.total??root.totalnum??root.songnum??root.total_song_num??summary.trackCount);
    const known=Number.isSafeInteger(total)&&total>=0;
    return {summary,tracks:{items,page,pageSize,...(known?{total}:{}),hasMore:rows.length>0&&(known?page*pageSize<total:rows.length===pageSize)}};
  }

  globalThis.meloxPlugin = {
    async uiPage(req) { if(req.entry!=='login') throw {code:'INVALID_ARGUMENT'}; return {title:'酷我音乐登录',template:'connection',controls:[{"id":"kuwoSms","type":"nativeSignIn","label":"用手机号验证","value":"kuwoSms"}]}; },
    async uiAction() { throw {code:'UNSUPPORTED_OPERATION'}; },
    async mediaOrder(requested,options) {
      if(!Array.isArray(options)||!options.length||options.length>128) throw {code:'INVALID_ARGUMENT'};
      const compare = (a,b) => Number(b.codec==='mp3')-Number(a.codec==='mp3');
      return {keys:options.slice().sort(compare).map(o=>o.key)};
    },
    accountSummary:profile,
    async authenticationStatus(host) {
      if (!host.account) return {type:'signedOut'};
      try { return {type:'signedIn',account:await profile(host)}; }
      catch (error) {
        if (error?.code==='LOGIN_REQUIRED') return {type:'expired',accountId:host.account.id};
        throw error;
      }
    },
    userPlaylists:library,
    async savedAlbums() { throw {code:'UNSUPPORTED_OPERATION'}; },
    async followedArtists() { throw {code:'UNSUPPORTED_OPERATION'}; },
    playlists:library,playlistDetail,
    async searchPlaylists(query,page,pageSize,host) {
      const needle=query.trim().toLowerCase();
      return windowOf((await collections(host)).items.filter(it=>it.title.toLowerCase().includes(needle)),page,pageSize);
    },
    async resolveDownload(item, quality, host) {
      if (item?.availability === 'previewOnly' || item?.availability === 'unavailable') return { type: 'unavailable' };
      const result = await globalThis.meloxPlugin.resolvePlayback(item, quality, host);
      if (result.type === 'preview') return { type: 'unavailable', reason: '试听片段不能作为完整曲目保存' };
      return result;
    },
    async search(query, page, pageSize, host) {
      if (!query.trim()) return { items: [], page, pageSize, total: 0, hasMore: false };
      const size = Math.min(pageSize, 50);
      const payload = await request(host, searchOrigin, '/r.s', {
        ft: 'music', itemset: 'web_2013', client: 'kt', vipver: '1', pn: page - 1,
        rn: size, encoding: 'utf8', all: query.trim(), rformat: 'json',
      });
      const rows = Array.isArray(payload.abslist) ? payload.abslist : [];
      const total = Number(payload.TOTAL ?? payload.HIT);
      const knownTotal = Number.isSafeInteger(total) && total >= 0;
      return { items: rows.slice(0, size).map(mapTrack).filter(Boolean), page, pageSize,
        ...(knownTotal ? { total } : {}), hasMore: knownTotal ? page * size < total : rows.length >= size };
    },
    async resolvePlayback(track, quality, host) {
      const id = songId(track.id);
      if (!id || track.availability === 'unavailable') return { type: 'unavailable' };
      const rejectedUrls = new Set();
      for (const format of quality === 'standard' ? ['mp3'] : ['mp3', 'aac']) {
        const payload = await request(host, musicOrigin, '/anti.s', {
          type: 'convert_url3', rid: `MUSIC_${id}`, format, response: 'url',
        });
        const url = Number(payload.code) === 200 ? mediaUrl(payload.url) : null;
        if (!url || rejectedUrls.has(url)) continue;
        const expected = track.durationMs;
        if (host.media && expected > 15000) {
          const actual = await host.media.durationMs(url).catch(() => null);
          if (actual > 0 && actual < expected * 0.75 && expected - actual >= 15000) {
            rejectedUrls.add(url);
            continue;
          }
        }
        return { type: 'playable', url, format, actualQuality: 'standard', headers: { Referer: 'https://www.kuwo.cn/' } };
      }
      return rejectedUrls.size ? { type: 'unavailable', reason: '酷我音乐只返回了短音频' } : { type: 'unavailable' };
    },
    async lyrics(track, host) {
      const id = songId(track.id);
      if (!id) return { lines: [] };
      const payload = await request(host, mobileOrigin, '/newh5/singles/songinfoandlrc', { musicId: id });
      const rows = Array.isArray(payload.data?.lrclist) ? payload.data.lrclist : [];
      const lines = [];
      for (const row of rows) {
        const timeMs = Math.round(Number(row?.time) * 1000);
        const lyric = text(row?.lineLyric);
        if (lyric && row.time !== '' && row.time != null && timeMs >= 0 && timeMs <= 86400000) {
          lines.push({ timeMs, text: lyric.slice(0, 4096) });
        }
      }
      return { lines: lines.sort((a, b) => a.timeMs - b.timeMs).slice(0, 2000) };
    },
  };
})();
