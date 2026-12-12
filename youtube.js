'use strict';

/* ---------- músicas completas pelo player oficial do YouTube ---------- */

// Links e playlists colados na busca tocam sem chave nenhuma.
// Achar sozinho um sucesso da lista precisa de uma chave gratuita da "YouTube Data API v3" (Ajustes).
// O player precisa ficar visível (regra do YouTube) e não passa pelos efeitos da mesa de DJ.

const capaDoVideo = id => `https://i.ytimg.com/vi/${id}/mqdefault.jpg`;

/* Entende um link do YouTube colado. Devolve null se não for um. */
function lerLinkYoutube(texto) {
  let u;
  try { u = new URL(/^https?:\/\//i.test(texto) ? texto : `https://${texto}`); } catch { return null; }
  const site = u.hostname.replace(/^(www|m|music)\./, '');
  if (!['youtube.com', 'youtu.be', 'youtube-nocookie.com'].includes(site)) return null;
  const video = site === 'youtu.be'
    ? u.pathname.slice(1)
    : u.searchParams.get('v') || u.pathname.match(/^\/(?:shorts|embed|live)\/([^/]+)/)?.[1];
  const videoId = /^[\w-]{11}$/.test(video || '') ? video : '';
  let playlist = u.searchParams.get('list') || '';
  // Os "mixes" automáticos (RD...) não tocam fora do YouTube: fica só o vídeo.
  if (!/^[\w-]{10,}$/.test(playlist) || (videoId && playlist.startsWith('RD'))) playlist = '';
  if (!videoId && !playlist) return null;
  return {
    id: playlist ? `ytl-${playlist}` : `yt-${videoId}`,
    videoId,
    playlist,
    posicao: Math.max(0, (+u.searchParams.get('index') || 1) - 1),
    titulo: playlist ? 'Playlist do YouTube' : 'Vídeo do YouTube',
    artista: 'YouTube',
    genero: '',
    capa: videoId ? capaDoVideo(videoId) : '',
    fonte: 'youtube',
  };
}

const youtube = {
  playlistSalva: '',
  player: null,
  ativo: false,
  musica: null,
  lista: [],
  indice: 0,
  candidatos: [],
  pedido: 0,
  falhas: 0,
  pronto: null,

  get chave() { return guardado.ler('chaveYT', ''); },

  get tocando() { return this.player?.getPlayerState?.() === 1; },

  carregarApi() {
    return this.pronto ||= new Promise((resolve, reject) => {
      window.onYouTubeIframeAPIReady = () => {
        const p = new YT.Player('yt-video', {
          width: '100%', height: '100%',
          playerVars: { rel: 0, playsinline: 1 },
          events: {
            onReady: () => { this.player = p; p.setVolume(volumeGeral() * 100); resolve(p); },
            onStateChange: e => {
              if (e.data === 1) { this.falhas = 0; this.identificar(); }
              // Numa playlist o próprio player passa para a seguinte.
              if (e.data === 0 && this.ativo && !this.musica.playlist) this.proxima();
              atualizarEstado();
            },
            onError: () => this.tentarOutro(),
          },
        });
      };
      const s = document.createElement('script');
      s.src = 'https://www.youtube.com/iframe_api';
      s.onerror = () => { this.pronto = null; s.remove(); reject(new Error('Não consegui abrir o YouTube.')); };
      document.head.append(s);
    });
  },

  async videos(musica) {
    const cache = guardado.ler('videos', {});
    if (cache[musica.id]) return [...cache[musica.id]];
    const q = encodeURIComponent(`${musica.artista} ${musica.titulo}`);
    const r = await fetch(`https://www.googleapis.com/youtube/v3/search?part=id&type=video&videoEmbeddable=true&maxResults=4&regionCode=BR&q=${q}&key=${encodeURIComponent(this.chave)}`);
    if (!r.ok) {
      throw new Error(r.status === 403 || r.status === 429
        ? 'O YouTube recusou: cota diária esgotada ou API não ativada.'
        : 'O YouTube recusou a chave. Confira em Ajustes.');
    }
    const ids = ((await r.json()).items || []).map(i => i.id.videoId).filter(Boolean);
    if (!ids.length) throw new Error('Não achei essa música no YouTube.');
    cache[musica.id] = ids;
    guardado.gravar('videos', Object.fromEntries(Object.entries(cache).slice(-300)));
    return [...ids];
  },

  /* Prepara o painel do vídeo e para o resto. */
  abrir(musica, lista) {
    pausarTudo();
    this.ativo = true;
    this.musica = musica;
    this.lista = lista;
    this.indice = Math.max(0, lista.findIndex(m => m.id === musica.id));
    this.player?.stopVideo?.();
    $('#yt').hidden = false;
    atualizarEstado();
    return ++this.pedido;
  },

  /* Link ou playlist colados: não precisa de chave. */
  async tocarLink(musica, lista = [musica]) {
    const pedido = this.abrir(musica, lista);
    this.playlistSalva = '';
    try {
      const player = await this.carregarApi();
      if (pedido !== this.pedido) return;
      if (musica.playlist) player.loadPlaylist({ listType: 'playlist', list: musica.playlist, index: musica.posicao || 0 });
      else player.loadVideoById(musica.videoId);
    } catch (e) {
      if (pedido !== this.pedido) return;
      this.fechar();
      avisar(e.message);
    }
  },

  /* O título só é conhecido depois que o vídeo começa. */
  identificar() {
    const m = this.musica;
    if (!this.ativo || m?.fonte !== 'youtube') return;
    const d = this.player.getVideoData();
    if (!d?.video_id) return;
    this.musica = { ...m, videoId: d.video_id, titulo: d.title || m.titulo, artista: d.author || m.artista, capa: capaDoVideo(d.video_id) };
    if (!m.playlist) {
      lembrar(this.musica);
    } else {
      this.musica.id = `yt-${d.video_id}`;
      if (this.playlistSalva !== m.playlist) {
        this.playlistSalva = m.playlist;
        lembrar({ ...this.musica, id: `ytl-${m.playlist}`, titulo: `Playlist: ${this.musica.titulo}`, posicao: 0, videoId: '' });
      }
    }
  },

  async tocar(musica, lista = [musica]) {
    const pedido = this.abrir(musica, lista);
    lembrar(musica);
    try {
      const [ids, player] = await Promise.all([this.videos(musica), this.carregarApi()]);
      if (pedido !== this.pedido) return;
      this.candidatos = ids;
      player.loadVideoById(this.candidatos.shift());
    } catch (e) {
      if (pedido !== this.pedido) return;
      // Sem vídeo: toca a prévia para não ficar em silêncio.
      this.fechar();
      avisar(`${e.message} Tocando a prévia.`);
      escolher(musica, lista);
    }
  },

  tentarOutro() {
    if (!this.ativo) return;
    if (this.musica.fonte === 'youtube') {
      if (this.musica.playlist && ++this.falhas <= 3) this.player.nextVideo();
      else avisar('Esse link não permite tocar fora do YouTube, ou não existe.');
      return;
    }
    if (this.candidatos.length) this.player.loadVideoById(this.candidatos.shift());
    else if (++this.falhas <= 3) this.proxima();
    else avisar('Esses vídeos não permitem tocar fora do YouTube.');
  },

  proxima() {
    if (this.musica?.playlist) return this.player?.nextVideo();
    const m = this.lista[this.indice + 1];
    if (m) abrirMusica(m, this.lista);
  },

  anterior() {
    const recomecar = this.player?.getCurrentTime?.() > 5;
    if (!recomecar && this.musica?.playlist) this.player?.previousVideo();
    else if (recomecar || !this.indice) this.player?.seekTo(0, true);
    else abrirMusica(this.lista[this.indice - 1], this.lista);
  },

  alternar() {
    if (!this.player) return;
    this.tocando ? this.player.pauseVideo() : this.player.playVideo();
  },

  fechar() {
    this.pedido++;
    this.ativo = false;
    this.player?.stopVideo?.();
    $('#yt').hidden = true;
    atualizarEstado();
  },
};
