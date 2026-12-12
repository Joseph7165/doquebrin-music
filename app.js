'use strict';

const API = 'https://api.audius.co/v1';
const APP = 'app_name=webplayer';
const GENEROS = ['Electronic', 'House', 'Hip-Hop/Rap', 'Trap', 'Pop', 'Latin', 'R&B/Soul', 'Rock', 'Funk', 'Reggae'];

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const relogio = s => isFinite(s) ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '0:00';

let ctx, master, gravacaoDest;
let ativo = 0;            // deck que está "no ar"
let fila = [];
let historico = [];
let locais = [];
let generoAtual = '';
let transicao = null;     // {timer, inicio, dur, de, para}
let pedidoFila = 0;
let falhasSeguidas = 0;
let avancando = false;    // evita pedir a próxima várias vezes ao mesmo tempo
let relogioAviso;

/* ---------- músicas ---------- */

function converter(t) {
  return {
    id: t.id,
    titulo: t.title,
    artista: t.user?.name || 'Artista desconhecido',
    genero: t.genre || '',
    bpm: t.bpm || 0,
    capa: t.artwork?.['480x480'] || '',
    url: `${API}/tracks/${t.id}/stream?${APP}`,
  };
}

async function buscarApi(caminho) {
  const r = await fetch(`${API}${caminho}${caminho.includes('?') ? '&' : '?'}${APP}`);
  if (!r.ok) throw new Error(r.status);
  const { data } = await r.json();
  return (data || []).filter(t => t.is_streamable !== false && !t.is_stream_gated).map(converter);
}

const emAlta = genero => buscarApi(`/tracks/trending?limit=60${genero ? '&genre=' + encodeURIComponent(genero) : ''}`);

function embaralhar(lista) {
  for (let i = lista.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [lista[i], lista[j]] = [lista[j], lista[i]];
  }
  return lista;
}

/* Monta a fila só com músicas do mesmo gênero da que foi escolhida. */
async function montarFila(musica) {
  const pedido = ++pedidoFila;
  generoAtual = musica.genero;
  $('#sala-genero').textContent = generoAtual ? `Gênero: ${generoAtual}` : 'Gênero não informado';
  fila = [];
  desenharFila();
  let lista;
  if (musica.local) {
    lista = locais.filter(m => m.id !== musica.id);
  } else {
    try {
      lista = embaralhar(await emAlta(musica.genero));
    } catch {
      lista = [];
    }
  }
  if (pedido !== pedidoFila) return;
  const tocadas = new Set([musica.id, ...historico.slice(-30).map(m => m.id)]);
  fila = lista.filter(m => !tocadas.has(m.id) && (musica.local || !musica.genero || m.genero === musica.genero));
  desenharFila();
  prepararProxima();
}

/* ---------- áudio ---------- */

function iniciarAudio() {
  if (ctx) { if (ctx.state !== 'running') ctx.resume(); return; }
  ctx = new AudioContext();
  master = ctx.createGain();
  master.gain.value = +$('#master').value;
  const limitador = ctx.createDynamicsCompressor();
  limitador.threshold.value = -3;
  limitador.ratio.value = 12;
  gravacaoDest = ctx.createMediaStreamDestination();
  master.connect(limitador);
  limitador.connect(ctx.destination);
  limitador.connect(gravacaoDest);
  decks.forEach(d => d.ligar());
  aplicarCross(+$('#cross').value);
}

function filtroBiquad(tipo, freq) {
  const f = ctx.createBiquadFilter();
  f.type = tipo;
  f.frequency.value = freq;
  return f;
}

class Deck {
  constructor(i) {
    this.i = i;
    this.musica = null;
    this.loop = null;
    this.marcas = [null, null, null];
    this.automatico = false;
    this.el = $(`.deck[data-deck="${i}"]`);
    this.el.append($('#modelo-deck').content.cloneNode(true));
    $('.letra', this.el).textContent = i ? 'B' : 'A';
    this.audio = new Audio();
    this.audio.crossOrigin = 'anonymous';
    this.audio.preload = 'auto';
    this.audio.preservesPitch = false;
    this.ligarControles();
  }

  ligar() {
    const fonte = ctx.createMediaElementSource(this.audio);
    this.grave = filtroBiquad('lowshelf', 250);
    this.medio = filtroBiquad('peaking', 1000);
    this.agudo = filtroBiquad('highshelf', 4000);
    this.filtro = filtroBiquad('allpass', 1000);
    this.volume = ctx.createGain();
    this.lado = ctx.createGain();
    this.envioEco = ctx.createGain();
    this.envioEco.gain.value = 0;
    this.atraso = ctx.createDelay(2);
    const retorno = ctx.createGain();
    retorno.gain.value = 0.55;
    fonte.connect(this.grave).connect(this.medio).connect(this.agudo).connect(this.filtro).connect(this.volume).connect(this.lado).connect(master);
    this.volume.connect(this.envioEco).connect(this.atraso);
    this.atraso.connect(retorno).connect(this.atraso);
    this.atraso.connect(this.lado);
    this.volume.gain.value = +$('.volume', this.el).value;
    $$('[data-eq]', this.el).forEach(c => this[c.dataset.eq].gain.value = +c.value);
    this.ajustarFiltro(+$('.filtro', this.el).value);
  }

  ajustarFiltro(v) {
    if (!ctx) return;
    if (Math.abs(v) < 0.05) { this.filtro.type = 'allpass'; return; }
    this.filtro.type = v < 0 ? 'lowpass' : 'highpass';
    const f = v < 0 ? 20000 * Math.pow(0.01, -v) : 20 * Math.pow(250, v);
    this.filtro.frequency.setTargetAtTime(f, ctx.currentTime, 0.02);
    this.filtro.Q.value = 2;
  }

  carregar(musica, automatico = false) {
    this.musica = musica;
    this.automatico = automatico;
    this.loop = null;
    this.marcas = [null, null, null];
    this.audio.src = musica.url;
    this.definirVelocidade(100);
    $('.titulo', this.el).textContent = musica.titulo;
    $('.artista', this.el).textContent = musica.artista;
    $('.bpm', this.el).textContent = musica.bpm ? `${Math.round(musica.bpm)} BPM` : '-- BPM';
    const img = $('.disco img', this.el);
    musica.capa ? img.src = musica.capa : img.removeAttribute('src');
    $$('[data-loop],[data-cue]', this.el).forEach(b => b.classList.remove('ligado'));
  }

  async tocar() {
    if (!this.musica) return;
    iniciarAudio();
    try { await this.audio.play(); } catch (e) { if (e.name === 'NotAllowedError') avisar('Clique em Tocar para começar.'); }
  }

  alternar() { this.audio.paused ? this.tocar() : this.audio.pause(); }

  definirVelocidade(pct) {
    pct = Math.min(150, Math.max(50, pct));
    this.audio.defaultPlaybackRate = this.audio.playbackRate = pct / 100;
    $('.velocidade', this.el).value = pct;
    $('.vel', this.el).textContent = `${Math.round(pct)}%`;
  }

  sincronizar() {
    const outro = decks[1 - this.i];
    if (!this.musica?.bpm || !outro.musica?.bpm) { avisar('Sync precisa do BPM nas duas músicas.'); return; }
    let r = outro.musica.bpm * outro.audio.playbackRate / this.musica.bpm;
    while (r > 1.45) r /= 2;
    while (r < 0.7) r *= 2;
    this.definirVelocidade(r * 100);
  }

  alternarLoop(tempos, botao) {
    const mesmo = this.loop?.tempos === tempos;
    this.loop = null;
    $$('[data-loop]', this.el).forEach(b => b.classList.remove('ligado'));
    if (mesmo || !this.musica) return;
    const inicio = this.audio.currentTime;
    this.loop = { tempos, inicio, fim: inicio + tempos * 60 / (this.musica.bpm || 120) };
    botao.classList.add('ligado');
  }

  conferirLoop() {
    if (this.loop && this.audio.currentTime >= this.loop.fim) this.audio.currentTime = this.loop.inicio;
  }

  ligarControles() {
    const el = this.el, a = this.audio;
    $('.play', el).onclick = () => this.alternar();
    $('.inicio', el).onclick = () => a.currentTime = 0;
    $('.sync', el).onclick = () => this.sincronizar();
    $('.velocidade', el).oninput = e => this.definirVelocidade(+e.target.value);
    $('.velocidade', el).ondblclick = () => this.definirVelocidade(100);
    $('.tom', el).onchange = e => a.preservesPitch = e.target.checked;
    $('.volume', el).oninput = e => { if (ctx) this.volume.gain.value = +e.target.value; };
    $$('[data-eq]', el).forEach(c => {
      c.oninput = () => { if (ctx) this[c.dataset.eq].gain.value = +c.value; };
      c.ondblclick = () => { c.value = 0; c.oninput(); };
    });
    const filtro = $('.filtro', el);
    filtro.oninput = () => this.ajustarFiltro(+filtro.value);
    filtro.ondblclick = () => { filtro.value = 0; this.ajustarFiltro(0); };
    $('.posicao', el).oninput = e => { if (a.duration) a.currentTime = e.target.value * a.duration; };
    $$('[data-loop]', el).forEach(b => b.onclick = () => this.alternarLoop(+b.dataset.loop, b));
    $$('[data-cue]', el).forEach(b => {
      const n = +b.dataset.cue;
      b.onclick = () => {
        if (!this.musica) return;
        if (this.marcas[n] === null) { this.marcas[n] = a.currentTime; b.classList.add('ligado'); }
        else { this.loop = null; $$('[data-loop]', el).forEach(x => x.classList.remove('ligado')); a.currentTime = this.marcas[n]; this.tocar(); }
      };
      b.oncontextmenu = e => { e.preventDefault(); this.marcas[n] = null; b.classList.remove('ligado'); };
    });
    $('.eco', el).onclick = e => {
      iniciarAudio();
      const ligado = e.target.classList.toggle('ligado');
      this.atraso.delayTime.value = 45 / ((this.musica?.bpm || 120) * a.playbackRate); // 3/4 de tempo
      this.envioEco.gain.setTargetAtTime(ligado ? 0.7 : 0, ctx.currentTime, 0.02);
    };

    // Disco: arrastar em círculo volta/avança (uma volta = 4 segundos)
    const disco = $('.disco', el);
    let angulo = null;
    const medir = e => {
      const r = disco.parentElement.getBoundingClientRect(), d = disco.getBoundingClientRect();
      return Math.atan2(e.clientY - (d.top + d.height / 2), e.clientX - (r.left + r.width / 2));
    };
    disco.onpointerdown = e => { disco.setPointerCapture(e.pointerId); angulo = medir(e); };
    disco.onpointerup = disco.onpointercancel = () => angulo = null;
    disco.onpointermove = e => {
      if (angulo === null || !a.duration) return;
      const novo = medir(e);
      let delta = novo - angulo;
      if (delta > Math.PI) delta -= 2 * Math.PI;
      if (delta < -Math.PI) delta += 2 * Math.PI;
      angulo = novo;
      a.currentTime = Math.min(a.duration, Math.max(0, a.currentTime + delta / (2 * Math.PI) * 4));
    };

    a.onplaying = () => { falhasSeguidas = 0; atualizarEstado(); };
    a.onplay = a.onpause = () => atualizarEstado();
    a.ontimeupdate = () => {
      this.conferirLoop();
      $('.agora', el).textContent = relogio(a.currentTime);
      if (a.duration) $('.posicao', el).value = a.currentTime / a.duration;
      // Mix automático perto do fim. Usa timeupdate porque continua rodando em segundo plano.
      if (this.i === ativo && $('#auto').checked && !transicao && !this.loop && !a.paused) {
        const resta = (a.duration - a.currentTime) / a.playbackRate;
        if (resta <= +$('#tempo-mix').value) proxima();
      }
    };
    a.onloadedmetadata = () => $('.total', el).textContent = relogio(a.duration);
    a.onended = () => { if (this.i === ativo && $('#auto').checked && !transicao) proxima(); };
    a.onerror = () => {
      if (!this.musica) return;
      avisar(`Não consegui tocar "${this.musica.titulo}".`);
      const eraAtivo = this.i === ativo;
      this.musica = null;
      atualizarEstado();
      if (eraAtivo && $('#auto').checked && ++falhasSeguidas <= 3) proxima();
    };
  }
}

const decks = [new Deck(0), new Deck(1)];

/* ---------- mistura ---------- */

// Curva de potência constante: no meio os dois lados somam sem perder volume.
function aplicarCross(x) {
  $('#cross').value = x;
  if (!ctx) return;
  decks.forEach(d => {
    d.lado.gain.cancelScheduledValues(0);
    d.lado.gain.value = d.i ? Math.sin(x * Math.PI / 2) : Math.cos(x * Math.PI / 2);
  });
}

function cancelarTransicao() {
  if (!transicao) return;
  clearTimeout(transicao.timer);
  transicao = null;
  aplicarCross(+$('#cross').value);
}

async function transicionar(para, segundos) {
  cancelarTransicao();
  const de = 1 - para, novo = decks[para], velho = decks[de];
  iniciarAudio();
  if (velho.audio.paused) segundos = 0;
  const t = transicao = { de, para, dur: segundos * 1000, inicio: 0, timer: 0 };
  aplicarCross(velho.audio.paused ? para : de);
  await novo.tocar();
  if (transicao !== t) return;
  ativo = para;
  historico.push(novo.musica);
  atualizarEstado();
  const concluir = () => {
    transicao = null;
    aplicarCross(para);
    velho.audio.pause();
    prepararProxima();
  };
  if (!segundos) return concluir();
  const curva = lado => Float32Array.from({ length: 64 }, (_, k) => {
    const p = k / 63, x = de + (para - de) * p;
    return lado ? Math.sin(x * Math.PI / 2) : Math.cos(x * Math.PI / 2);
  });
  decks.forEach(d => {
    d.lado.gain.cancelScheduledValues(0);
    d.lado.gain.setValueCurveAtTime(curva(d.i), ctx.currentTime, segundos);
  });
  t.inicio = performance.now();
  t.timer = setTimeout(concluir, t.dur);
}

// Deixa a próxima da fila carregada no deck livre.
function prepararProxima() {
  const livre = decks[1 - ativo];
  if (transicao || !livre.audio.paused || !fila.length || !decks[ativo].musica) return;
  if (livre.musica && !livre.automatico && !historico.includes(livre.musica)) return; // o DJ escolheu essa
  livre.carregar(fila.shift(), true);
  desenharFila();
}

async function proxima(segundos = +$('#tempo-mix').value) {
  if (transicao || avancando) return;
  avancando = true;
  try { await avancar(segundos); } finally { avancando = false; }
}

async function avancar(segundos) {
  const livre = decks[1 - ativo];
  if (!livre.musica || historico.includes(livre.musica)) {
    if (!fila.length) {
      const base = decks[ativo].musica || historico.at(-1);
      if (!base) return;
      historico = historico.slice(-5);
      await montarFila(base);
      if (transicao) return;
    }
    if (!livre.musica || historico.includes(livre.musica)) {
      if (!fila.length) { avisar('Não há mais músicas desse gênero.'); return; }
      livre.carregar(fila.shift(), true);
      desenharFila();
    }
  }
  await transicionar(livre.i, segundos);
}

function anterior() {
  const atual = decks[ativo];
  if (atual.audio.currentTime > 5 || historico.length < 2) { atual.audio.currentTime = 0; return; }
  cancelarTransicao();
  historico.pop();
  const musica = historico.pop();
  decks[1 - ativo].carregar(musica);
  transicionar(1 - ativo, 1);
}

/* Música escolhida na lista: toca e abre a mesa. */
async function escolher(musica) {
  iniciarAudio();
  cancelarTransicao();
  const destino = decks[ativo].audio.paused ? ativo : 1 - ativo;
  decks[1 - destino].automatico = true;
  decks[destino].carregar(musica);
  abrirSala();
  const fim = transicionar(destino, 2);
  montarFila(musica);
  await fim;
}

/* ---------- tela ---------- */

function avisar(texto) {
  $('#aviso').textContent = texto;
  $('#sala-genero').textContent = texto;
  clearTimeout(relogioAviso);
  relogioAviso = setTimeout(() => $('#sala-genero').textContent = generoAtual ? `Gênero: ${generoAtual}` : '', 4000);
}

function item(musica) {
  const li = document.createElement('li');
  const titulo = document.createElement('strong');
  const artista = document.createElement('small');
  titulo.textContent = musica.titulo;
  artista.textContent = [musica.artista, musica.genero].filter(Boolean).join(' · ');
  li.append(titulo, artista);
  return li;
}

function desenharLista(musicas) {
  $('#lista').replaceChildren(...musicas.map(m => {
    const li = item(m);
    const capa = document.createElement(m.capa ? 'img' : 'div');
    if (m.capa) { capa.src = m.capa; capa.loading = 'lazy'; capa.alt = ''; } else capa.className = 'semcapa';
    li.prepend(capa);
    li.tabIndex = 0;
    li.onclick = () => escolher(m);
    li.onkeydown = e => { if (e.key === 'Enter') escolher(m); };
    return li;
  }));
}

function desenharFila() {
  $('#fila').replaceChildren(...fila.slice(0, 15).map(m => {
    const li = item(m), texto = document.createElement('div');
    texto.append(...li.childNodes);
    li.append(texto);
    decks.forEach(d => {
      const b = document.createElement('button');
      b.textContent = `Deck ${d.i ? 'B' : 'A'}`;
      b.onclick = () => {
        if (!d.audio.paused) { avisar('Esse deck está tocando. Pause antes de trocar.'); return; }
        d.carregar(m);
        fila = fila.filter(x => x !== m);
        desenharFila();
      };
      li.append(b);
    });
    return li;
  }));
}

function atualizarEstado() {
  decks.forEach(d => {
    const tocando = !d.audio.paused;
    $('.play', d.el).textContent = tocando ? '❚❚ Pausar' : '▶ Tocar';
    $('.disco', d.el).classList.toggle('girando', tocando);
  });
  const d = decks[ativo], m = d.musica;
  $('#mini').hidden = !m;
  if (!m) return;
  $('#mini-titulo').textContent = m.titulo;
  $('#mini-artista').textContent = m.artista;
  m.capa ? $('#mini-capa').src = m.capa : $('#mini-capa').removeAttribute('src');
  $('#mini-play').textContent = d.audio.paused ? '▶' : '❚❚';
  document.title = d.audio.paused ? 'DOQUEBRIN MUSIC' : `▶ ${m.titulo} – DOQUEBRIN MUSIC`;
  if ('mediaSession' in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: m.titulo, artist: m.artista, album: 'DOQUEBRIN MUSIC',
      artwork: m.capa ? [{ src: m.capa, sizes: '480x480' }] : [],
    });
    navigator.mediaSession.playbackState = d.audio.paused ? 'paused' : 'playing';
  }
}

function abrirSala() { $('#sala').hidden = false; $('#inicio').hidden = true; scrollTo(0, 0); }
function fecharSala() { $('#sala').hidden = true; $('#inicio').hidden = false; }

function pausarTudo() { cancelarTransicao(); decks.forEach(d => d.audio.pause()); }

/* ---------- efeitos (sintetizados, sem arquivos) ---------- */

function efeito(nome) {
  iniciarAudio();
  const t = ctx.currentTime;
  const saida = ctx.createGain();
  saida.connect(master);
  const osc = (tipo, freq) => { const o = ctx.createOscillator(); o.type = tipo; o.frequency.value = freq; o.connect(saida); return o; };
  const envelope = (vol, dur) => { saida.gain.setValueAtTime(vol, t); saida.gain.exponentialRampToValueAtTime(0.001, t + dur); };
  if (nome === 'buzina') {
    envelope(0.25, 0.9);
    [440, 554, 659].forEach(f => { const o = osc('sawtooth', f); o.start(t); o.stop(t + 0.9); });
  } else if (nome === 'grave') {
    envelope(0.9, 1.2);
    const o = osc('sine', 120);
    o.frequency.exponentialRampToValueAtTime(30, t + 1);
    o.start(t); o.stop(t + 1.2);
  } else if (nome === 'subida') {
    saida.gain.setValueAtTime(0.02, t);
    saida.gain.exponentialRampToValueAtTime(0.3, t + 2);
    const o = osc('sawtooth', 150);
    o.frequency.exponentialRampToValueAtTime(1800, t + 2);
    o.start(t); o.stop(t + 2);
  } else {
    const n = Math.floor(ctx.sampleRate * 0.35), buf = ctx.createBuffer(1, n, ctx.sampleRate), dados = buf.getChannelData(0);
    for (let i = 0; i < n; i++) dados[i] = Math.random() * 2 - 1;
    const fonte = ctx.createBufferSource(), f = filtroBiquad('bandpass', 500);
    f.Q.value = 6;
    [3000, 600, 2500, 400].forEach((hz, i) => f.frequency.linearRampToValueAtTime(hz, t + 0.08 * (i + 1)));
    fonte.buffer = buf;
    fonte.connect(f).connect(saida);
    saida.gain.value = 0.8;
    fonte.start(t);
  }
}

/* ---------- gravação ---------- */

let gravador;
function alternarGravacao() {
  iniciarAudio();
  if (gravador?.state === 'recording') { gravador.stop(); return; }
  const partes = [];
  gravador = new MediaRecorder(gravacaoDest.stream);
  gravador.ondataavailable = e => partes.push(e.data);
  gravador.onstop = () => {
    const link = $('#baixar');
    if (link.href) URL.revokeObjectURL(link.href);
    link.href = URL.createObjectURL(new Blob(partes, { type: gravador.mimeType }));
    link.download = `remix-doquebrin.${gravador.mimeType.includes('mp4') ? 'm4a' : 'webm'}`;
    link.hidden = false;
    $('#gravar').classList.remove('ligado');
    $('#gravar').textContent = '● Gravar remix';
  };
  gravador.start();
  $('#gravar').classList.add('ligado');
  $('#gravar').textContent = '■ Parar gravação';
}

/* ---------- ligações ---------- */

let pedidoLista = 0;
async function mostrar(titulo, carregar) {
  const pedido = ++pedidoLista;
  fecharSala();
  $('#titulo-lista').textContent = titulo;
  $('#aviso').textContent = 'Carregando...';
  desenharLista([]);
  try {
    const musicas = await carregar();
    if (pedido !== pedidoLista) return;
    $('#aviso').textContent = musicas.length ? '' : 'Nada encontrado.';
    desenharLista(musicas);
  } catch {
    if (pedido === pedidoLista) $('#aviso').textContent = 'Não foi possível carregar. Confira sua internet e tente de novo.';
  }
}

['', ...GENEROS].forEach(g => {
  const b = document.createElement('button');
  b.textContent = g || 'Em alta';
  b.onclick = () => mostrar(b.textContent, () => emAlta(g));
  $('#generos').append(b);
});

$('#busca').onsubmit = e => {
  e.preventDefault();
  const q = $('#q').value.trim();
  if (q) mostrar(`Resultados para "${q}"`, () => buscarApi(`/tracks/search?query=${encodeURIComponent(q)}`));
};

$('#arquivos').onchange = e => {
  const novas = [...e.target.files].map(f => ({
    id: `local-${f.name}-${f.size}`,
    titulo: f.name.replace(/\.[^.]+$/, ''),
    artista: 'Arquivo do computador',
    genero: 'Minhas músicas',
    bpm: 0, capa: '', local: true,
    url: URL.createObjectURL(f),
  }));
  locais = [...locais.filter(m => !novas.some(n => n.id === m.id)), ...novas];
  if (locais.length) mostrar('Minhas músicas', async () => locais);
  e.target.value = '';
};

const botaoPlay = () => {
  const d = decks[ativo];
  if (d.audio.paused) d.tocar(); else pausarTudo();
};

$('#voltar').onclick = fecharSala;
$('#abrir-sala').onclick = abrirSala;
$('#mini-play').onclick = botaoPlay;
$('#mini-prox').onclick = () => proxima(2);
$('#mini-ant').onclick = anterior;
$('#mixar').onclick = () => proxima();
$('#cross').oninput = e => {
  const x = +e.target.value;
  cancelarTransicao();
  aplicarCross(x);
  if (x !== 0.5) {
    const lado = x > 0.5 ? 1 : 0;
    if (lado !== ativo && !decks[lado].audio.paused) {
      ativo = lado;
      historico.push(decks[lado].musica);
      atualizarEstado();
    }
  }
};
$('#master').oninput = e => { if (ctx) master.gain.value = +e.target.value; };
$$('[data-pad]').forEach(b => b.onclick = () => efeito(b.dataset.pad));
$('#gravar').onclick = alternarGravacao;

document.addEventListener('keydown', e => {
  if (e.code === 'Space' && !e.target.closest('input,button,select,a,label') && decks[ativo].musica) {
    e.preventDefault();
    botaoPlay();
  }
});

if ('mediaSession' in navigator) {
  const ms = navigator.mediaSession;
  ms.setActionHandler('play', () => decks[ativo].tocar());
  ms.setActionHandler('pause', pausarTudo);
  ms.setActionHandler('nexttrack', () => proxima(2));
  ms.setActionHandler('previoustrack', anterior);
}

// Loop preciso e crossfader animado enquanto a janela está visível.
(function quadro() {
  decks.forEach(d => d.conferirLoop());
  if (transicao?.inicio) {
    const p = Math.min(1, (performance.now() - transicao.inicio) / transicao.dur);
    $('#cross').value = transicao.de + (transicao.para - transicao.de) * p;
  }
  requestAnimationFrame(quadro);
})();

if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js');

mostrar('Em alta', () => emAlta(''));
