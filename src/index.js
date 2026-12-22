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
        const primary = (fields.bitrate ?? '').trim();
        const parsed = /^[+-]?\d+$/.test(primary) ? Number(primary) : NaN;
        const usable = Number.isInteger(parsed) && parsed >= -2147483648 && parsed <= 2147483647;
        consider(fields.format ?? '', usable ? parsed : fields.br);
      }
    }
    if (!best) consider(text(row.FORMAT), Number(row.BITRATE) > 0 ? row.BITRATE : row.bitrate);
    return best;
  }

  function mapTrack(row) {
    const id = collectionId(row?.DC_TARGETID) ?? collectionId(row?.MUSICRID);
    if (!id) return null;
    const album = text(row.ALBUM);
    const albumId = collectionId(row.ALBUMID);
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
  const collectionId = value => {
    const id = songId(value);
    return id && (id.length < 19 || (id.length === 19 && id <= '9223372036854775807')) ? id : null;
  };
  const firstText = (...values) => values.map(text).find(Boolean);
  const firstId = (...values) => values.map(collectionId).find(Boolean);
  const knownCount = (value, max = Number.MAX_SAFE_INTEGER) => {
    if (typeof value !== 'number' && (typeof value !== 'string' || !/^(?:0|[1-9]\d*)$/.test(value))) return undefined;
    const n = Number(value);
    return Number.isSafeInteger(n) && n >= 0 && n <= max ? n : undefined;
  };
  function collectionArt(...candidates) {
    for (const value of candidates) {
      const raw = text(value);
      if (!raw || raw.length > 2048) continue;
      if (/^https?:\/\/img1\.kuwo\.cn\/[^\s\\#]+$/i.test(raw)) return raw.replace(/^http:/i, 'https:');
      if (/^(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*\.(?:jpg|jpeg|png|webp)$/i.test(raw)) return coverUrl(raw);
    }
    return undefined;
  }

  async function collections(host) {
    const {rows,root}=await privateList(host,'https://nplserver.kuwo.cn/pl.svc?op=getlistbyuid&newver=3&bigid=1',['data','playlist','playlists','pl','list']);
    const owners = [root.uid, root.userId, root.data?.uid, root.data?.userId].filter(value => value != null);
    const expected = host.account.accountId;
    const ownerIds = new Set(owners.map(collectionId));
    if (ownerIds.has(null) || ownerIds.size > 1 || (expected && owners.length && !ownerIds.has(expected))) throw {code:'LOGIN_REQUIRED'};
    const items=rows.map(row=>{
      const id=firstId(row?.id, row?.pid, row?.playlistid, row?.sourceid, row?.listid);
      if (!id) return null;
      const title=(firstText(row.name, row.title, row.listname, row.playlistname) || '酷我歌单').slice(0,512);
      const artworkUrl=collectionArt(row.pic, row.picurl, row.img, row.album_pic, row.logo);
      const creatorName=firstText(row.username, row.creator, row.nickname);
      const description=firstText(row.desc, row.description);
      const trackCount=knownCount(row.songnum ?? row.songcount ?? row.count, 2147483647);
      const playCount=knownCount(row.playnum ?? row.playcount ?? row.listennum);
      return {id,title,...(artworkUrl ? {artworkUrl} : {}), ...(creatorName ? {creatorName:creatorName.slice(0, 512)} : {}),
        ...(description ? {description:description.slice(0, 4096)} : {}),
        ...(trackCount !== undefined ? {trackCount} : {}), ...(playCount !== undefined ? {playCount} : {})};
    }).filter(Boolean);
    return {items,root,owner:owners.length ? ownerIds.values().next().value : undefined};
  }
  const windowOf=(items,page,pageSize)=>({items:items.slice((page-1)*pageSize,page*pageSize),page,pageSize,total:items.length,hasMore:page*pageSize<items.length});
  async function library(page,size,host) { return windowOf((await collections(host)).items,page,size); }
  async function profile(host) {
    if (!host.account) return null;
    const {root,owner}=await collections(host);
    const id=owner ?? collectionId(host.account.accountId);
    if (!id) throw {code:'LOGIN_REQUIRED'};
    return {id,displayName:text(root.nickname ?? root.username ?? root.data?.nickname ?? root.data?.username).slice(0,120)||'酷我音乐用户'};
  }
  async function playlistDetail(id,page,pageSize,host) {
    if (typeof id !== 'string' || collectionId(id) !== id) throw {code:'NOT_FOUND'};
    if (!Number.isSafeInteger(page) || page < 1 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100 ||
        (page - 1) * pageSize > 2147483647) throw {code:'INVALID_ARGUMENT'};
    const matches=(await collections(host)).items.filter(it=>it.id===id);
    if (matches.length !== 1) throw {code: matches.length ? 'CONFLICT' : 'NOT_FOUND'};
    const summary=matches[0];
    const {rows,root}=await privateList(host,`https://mobilist.kuwo.cn/list.s?user={{auth.uid}}&type=songlist&id=${id}&pn=${page-1}&rn=${pageSize}&corp=kuwo&newver=3&hasmv=1&hasinner=1&apiv=0&isnew=2&newcate=1&isvip=0`,['musiclist','abslist','songlist','list','data']);
    const returned=[root.playlistid, root.pid, root.data?.playlistid, root.data?.pid].filter(value => value != null);
    if (returned.some(value => collectionId(value)!==id) || rows.length>pageSize) throw {code:'CONFLICT'};
    const items=rows.map(r=>{
      if (!r || typeof r !== 'object') return null;
      const rid=firstId(r.rid,r.musicrid,r.DC_TARGETID,r.id,r.MUSICRID);
      if (!rid) return null;
      const track=mapTrack({...r,DC_TARGETID:rid,NAME:firstText(r.name,r.songname,r.title,r.musicname,r.NAME),
        ARTIST:firstText(r.artist,r.artistname,r.singer,r.singername,r.ARTIST), ALBUM:firstText(r.album,r.albumname,r.ALBUM),
        DURATION:r.duration??r.song_duration??r.DURATION});
      const artworkUrl=collectionArt(r.albumpic,r.album_pic,r.pic,r.picurl,r.web_albumpic_short);
      return {...track, artworkUrl, ...(track.album ? {album:{...track.album, artworkUrl}} : {})};
    }).filter(Boolean);
    if (items.length!==rows.length) throw {code:'CONFLICT'};
    const rawTotal=root.total??root.totalnum??root.songnum??root.total_song_num??root.data?.total??root.data?.totalnum??summary.trackCount;
    const total=knownCount(rawTotal);
    if (rawTotal != null && total === undefined) throw {code:'CONFLICT'};
    const offset=(page-1)*pageSize;
    if (total !== undefined && rows.length !== Math.max(0, Math.min(pageSize,total-offset))) throw {code:'CONFLICT'};
    return {summary,tracks:{items,page,pageSize,...(total!==undefined?{total}:{}),hasMore:total!==undefined?offset+pageSize<total:rows.length===pageSize}};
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
      if (!Number.isInteger(page) || page < 1 || page > 2147483647 || !Number.isInteger(pageSize) ||
          pageSize < 1 || pageSize > 100) throw { code: 'INVALID_ARGUMENT' };
      const keyword = query.trim();
      if (!keyword) return { items: [], page, pageSize, total: 0, hasMore: false };
      const width = Math.min(pageSize, 50);
      const start = (page - 1) * pageSize;
      const end = start + pageSize;
      const last = Math.floor((end - 1) / width);
      if (last >= 2147483647) throw { code: 'INVALID_ARGUMENT' };
      const items = [];
      let total;
      let hasMore = false;
      for (let wire = Math.floor(start / width); wire <= last; wire++) {
        const payload = await request(host, searchOrigin, '/r.s', {
          ft: 'music', itemset: 'web_2013', client: 'kt', vipver: '1', pn: wire,
          rn: width, encoding: 'utf8', all: keyword, rformat: 'json',
        });
        const count = knownCount(payload?.TOTAL) ?? knownCount(payload?.HIT);
        const offset = wire * width;
        const rows = payload?.abslist ?? (count !== undefined && count <= offset ? [] : null);
        if (!Array.isArray(rows) || rows.length > width || (count !== undefined && total !== undefined && count !== total)) {
          throw { code: 'CONFLICT' };
        }
        total ??= count;
        if (total !== undefined && ((wire !== Math.floor(start / width) && total < offset) ||
            rows.length !== Math.max(0, Math.min(width, total - offset)))) throw { code: 'CONFLICT' };
        const mapped = rows.map(mapTrack);
        if (mapped.some(row => row === null)) throw { code: 'CONFLICT' };
        items.push(...mapped.slice(Math.max(0, start - offset), Math.min(width, end - offset)));
        const upstreamMore = total !== undefined ? offset + width < total : rows.length === width;
        hasMore = upstreamMore || offset + rows.length > end;
        if (!upstreamMore) break;
      }
      return { items, page, pageSize, ...(total !== undefined ? { total } : {}), hasMore };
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
