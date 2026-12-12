'use strict';

/* ---------- de onde vêm as músicas ---------- */

// Sucessos conhecidos: paradas e busca da Apple (iTunes Brasil), sem chave. Áudio = prévia de 30 s.
// Independentes: Audius, músicas inteiras de artistas independentes.

const APPLE = 'https://itunes.apple.com';
const AUDIUS = 'https://api.audius.co/v1';
const AUDIUS_APP = 'app_name=webplayer';

const PARADAS = [
  ['', 'Em alta'], [1228, 'Sertanejo'], [1229, 'Funk'], [1226, 'Pagode'], [1223, 'Forró'], [1227, 'Samba'],
  [1225, 'MPB'], [22, 'Gospel'], [14, 'Pop'], [21, 'Rock'], [18, 'Rap'], [17, 'Dance'], [12, 'Latina'], [24, 'Reggae'],
];
const GENEROS_AUDIUS = ['Electronic', 'House', 'Hip-Hop/Rap', 'Trap', 'Pop', 'Latin', 'R&B/Soul', 'Rock', 'Funk', 'Reggae'];

const capaGrande = url => (url || '').replace(/\/\d+x\d+bb\./, '/400x400bb.');

async function pedirJson(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(r.status);
  return r.json();
}

/* Item das paradas (formato RSS da Apple). */
function daParada(e) {
  const previa = [e.link].flat().find(l => l?.attributes?.rel === 'enclosure');
  return previa && {
    id: `apple-${e.id.attributes['im:id']}`,
    titulo: e['im:name'].label,
    artista: e['im:artist']?.label || 'Artista desconhecido',
    genero: e.category?.attributes.label || '',
    generoId: +e.category?.attributes['im:id'] || 0,
    bpm: 0,
    capa: capaGrande(e['im:image']?.at(-1)?.label),
    url: previa.attributes.href,
    fonte: 'apple',
  };
}

/* Item da busca da Apple. */
function daBusca(t) {
  return {
    id: `apple-${t.trackId}`,
    titulo: t.trackName,
    artista: t.artistName,
    genero: t.primaryGenreName || '',
    generoId: PARADAS.find(([, nome]) => nome.toLowerCase() === (t.primaryGenreName || '').toLowerCase())?.[0] || 0,
    bpm: 0,
    capa: capaGrande(t.artworkUrl100),
    url: t.previewUrl,
    fonte: 'apple',
  };
}

const paradasVistas = new Map(); // evita baixar a mesma parada de novo nesta visita

async function parada(genero = '') {
  if (!paradasVistas.has(genero)) {
    const { feed } = await pedirJson(`${APPLE}/br/rss/topsongs/limit=100${genero ? '/genre=' + genero : ''}/json`);
    paradasVistas.set(genero, [feed.entry || []].flat().map(daParada).filter(Boolean));
  }
  return [...paradasVistas.get(genero)];
}

async function buscarSucessos(q) {
  const { results } = await pedirJson(`${APPLE}/search?country=BR&media=music&entity=song&limit=60&term=${encodeURIComponent(q)}`);
  return (results || []).filter(t => t.previewUrl).map(daBusca);
}

function doAudius(t) {
  return {
    id: t.id,
    titulo: t.title,
    artista: t.user?.name || 'Artista desconhecido',
    genero: t.genre || '',
    bpm: t.bpm || 0,
    capa: t.artwork?.['480x480'] || '',
    url: `${AUDIUS}/tracks/${t.id}/stream?${AUDIUS_APP}`,
    fonte: 'audius',
  };
}

async function buscarAudius(caminho) {
  const { data } = await pedirJson(`${AUDIUS}${caminho}${caminho.includes('?') ? '&' : '?'}${AUDIUS_APP}`);
  return (data || []).filter(t => t.is_streamable !== false && !t.is_stream_gated).map(doAudius);
}

const emAltaAudius = genero => buscarAudius(`/tracks/trending?limit=60${genero ? '&genre=' + encodeURIComponent(genero) : ''}`);

/* ---------- guardado neste computador ---------- */

const guardado = {
  ler(chave, padrao) {
    try { return JSON.parse(localStorage.getItem('doq.' + chave)) ?? padrao; } catch { return padrao; }
  },
  gravar(chave, valor) {
    try { localStorage.setItem('doq.' + chave, JSON.stringify(valor)); } catch { /* sem espaço ou modo privado */ }
  },
};
