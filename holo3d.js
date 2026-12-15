// holo3d.js — Visualizador 3D próprio das naves (OpenCTM + Three.js).
// Substitui o iframe do holoviewer da RSI: resolve o modelo .ctm da nave via GraphQL,
// decodifica OpenCTM MG2 (ctm.js + lzma.js) e renderiza num canvas com shader holográfico
// e controles de órbita/zoom/pan. Roda em robertsspaceindustries.com (mesma origem):
// sem iframe, sem recarregar página, sem reCAPTCHA.
(function () {
  'use strict';
  if (window.RWXHolo3D) return;

  const RSI = 'https://robertsspaceindustries.com';
  const GQL = RSI + '/graphql';
  // persisted query hashes do app da RSI. Se a RSI mudar o schema GraphQL, basta atualizar aqui.
  const HASH_ROUTE = '3d69fb2c48ed0866eccf11d1192c2b2473be243f584d15fc34e83206be259e3d'; // getRouteInfo: url -> shipSlug
  const HASH_GETSHIP = '94b8e045318ebcc91745a30b7a22ddc3736071cf887870e33e0a9093b27e5948'; // GetShip: slug -> media.ctm
  const IC = [{ name: '900', size: 'SIZE_900', ratio: 'RATIO_16_9', extension: 'WEBP' }];
  const SLUG_KEY = 'rwx_holo_slug_v2'; // cache url->slug
  const CTM_KEY = 'rwx_holo_ctm_v2';   // cache url->URL do .ctm
  const CFG_KEY = 'rwx_holo_cfg_v2';   // configurações do modelo (válidas p/ todos os modelos)

  // ---------------- resolver do modelo (url da nave -> slug -> media.ctm) ----------------
  // getRouteInfo resolve o slug de QUALQUER nave pela rota (inclusive naves não listadas na loja,
  // como Legionnaire/Odin, que não aparecem no GetShipList). Depois GetShip(slug) dá o media.ctm.
  const postText = (op, hash, variables) => fetch(GQL, {
    method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' },
    body: JSON.stringify([{ operationName: op, variables, extensions: { persistedQuery: { version: 1, sha256Hash: hash } } }])
  }).then(r => r.text());

  const lsGet = (k) => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} };

  async function resolveSlug(ship) {
    const map = lsGet(SLUG_KEY) || {};
    if (map[ship.url]) return map[ship.url];
    const ri = await postText('getRouteInfo', HASH_ROUTE, { route: '/en' + ship.url, lang: 'en' });
    const m = ri.match(/shipSlug[\\":\s]*([a-z0-9]{10,})/); // vem como "shipSlug":"<slug>" (escapado)
    const slug = m ? m[1] : null;
    if (slug) { map[ship.url] = slug; lsSet(SLUG_KEY, map); }
    return slug;
  }

  async function resolveCtmUrl(ship) {
    const ctmCache = lsGet(CTM_KEY) || {};
    if (ctmCache[ship.url]) return ctmCache[ship.url];
    const slug = await resolveSlug(ship);
    if (!slug) throw new Error('Could not locate this ship in the store');
    const gs = await postText('GetShip', HASH_GETSHIP, { storeFront: 'pledge', query: { ships: { slugs: [slug], imageComposer: IC, unslottedMedia: true } } });
    let ctm = (gs.match(/"ctm":"([^"]*\.ctm)"/i) || [])[1];
    if (!ctm) throw new Error('This ship has no published 3D (holo) model');
    ctm = ctm.replace(/\\\//g, '/');
    const full = ctm.indexOf('http') === 0 ? ctm : RSI + ctm;
    ctmCache[ship.url] = full; lsSet(CTM_KEY, ctmCache);
    return full;
  }

  // galeria oficial de fotos da nave (slot "media_list" do imageComposer do GetShip) — completa e
  // confiável, ao contrário de raspar a HTML (que na página React traz só a imagem de capa).
  const IC_PHOTOS = [{ name: 'full', size: 'SIZE_1100', ratio: 'RATIO_16_9', extension: 'WEBP' }];
  const PHOTO_KEY = 'rwx_holo_photos_v1';
  async function resolvePhotos(ship) {
    const cache = lsGet(PHOTO_KEY) || {};
    if (cache[ship.url]) return cache[ship.url];
    const slug = await resolveSlug(ship);
    if (!slug) return [];
    const gs = await postText('GetShip', HASH_GETSHIP, { storeFront: 'pledge', query: { ships: { slugs: [slug], imageComposer: IC_PHOTOS, unslottedMedia: true } } });
    let urls = [];
    try {
      const res = JSON.parse(gs)[0].data.store.search.resources[0];
      const ic = res.imageComposer || [];
      urls = ic.filter(x => x.slot === 'media_list' && x.url).map(x => (x.url.indexOf('http') === 0 ? x.url : RSI + x.url).replace(/\\\//g, '/'));
    } catch (e) {}
    if (urls.length) { cache[ship.url] = urls; lsSet(PHOTO_KEY, cache); }
    return urls;
  }

  // ---------------- decode OpenCTM -> THREE.BufferGeometry ----------------
  async function loadGeometry(ctmUrl) {
    // SEM credentials: alguns .ctm ficam em media.robertsspaceindustries.com (outra origem),
    // que permite CORS só para requisições sem credenciais. O arquivo é público (não precisa de login).
    const resp = await fetch(ctmUrl, { credentials: 'omit' });
    if (!resp.ok) throw new Error('Failed to download the model (' + resp.status + ')');
    const buf = await resp.arrayBuffer();
    const body = new CTM.File(new CTM.Stream(new Uint8Array(buf))).body; // decodifica MG2 (bloqueante ~300ms)
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(body.vertices, 3));
    if (body.normals) geo.setAttribute('normal', new THREE.BufferAttribute(body.normals, 3));
    geo.setIndex(new THREE.BufferAttribute(body.indices, 1));
    if (!body.normals) geo.computeVertexNormals();
    geo.center();
    geo.computeBoundingSphere();
    return geo;
  }

  // ---------------- shader holográfico ----------------
  function holoMaterial(wire) {
    return new THREE.ShaderMaterial({
      wireframe: !!wire,
      side: THREE.DoubleSide, // winding de algumas naves (ex.: Cutlass) é inconsistente → renderiza os 2 lados
      transparent: true,      // transparência por alpha (render multi-pass com pré-pass de profundidade)
      // uniforms ajustáveis pelo painel de configuração (persistidos p/ todos os modelos)
      uniforms: {
        uLight: { value: new THREE.Vector3(0.4, 0.75, 0.55).normalize() },
        uBright: { value: 1.0 }, uContrast: { value: 1.0 }, uSat: { value: 1.0 }, uOpacity: { value: 1.0 }, uRim: { value: 1.0 }, uHue: { value: 0.0 }
      },
      vertexShader:
        'varying vec3 vN; varying vec3 vV;\n' +
        'void main(){ vN = normalize(normalMatrix * normal); vec4 mv = modelViewMatrix * vec4(position,1.0); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }',
      fragmentShader:
        'uniform vec3 uLight; uniform float uBright, uContrast, uSat, uOpacity, uRim, uHue; varying vec3 vN; varying vec3 vV;\n' +
        // rotação de matiz em torno do eixo de luminância (Rodrigues) — uHue em radianos
        'vec3 hueShift(vec3 c, float h){ vec3 k = vec3(0.57735); float cs = cos(h), sn = sin(h); return c*cs + cross(k,c)*sn + k*dot(k,c)*(1.0-cs); }\n' +
        'void main(){\n' +
        '  vec3 N = normalize(vN); if (!gl_FrontFacing) N = -N; vec3 V = normalize(vV);\n' + // normal sempre p/ a câmera
        '  vec3 L = normalize(uLight);\n' +
        '  float fres = pow(1.0 - abs(dot(N, V)), 2.0);\n' +      // brilho de borda (fresnel)
        '  float diff = max(dot(N, L), 0.0);\n' +                 // sombreamento difuso (luz vinda de cima/frente)
        '  vec3 H = normalize(L + V);\n' +
        '  float spec = pow(max(dot(N, H), 0.0), 42.0);\n' +      // realce especular concentrado (sheen sutil)
        '  vec3 bodyDark = vec3(0.04, 0.13, 0.19);\n' +           // corpo em sombra (navy-teal escuro)
        '  vec3 bodyLit  = vec3(0.21, 0.41, 0.49);\n' +           // superfície iluminada (aço azul-esverdeado)
        '  vec3 rim      = vec3(0.50, 0.88, 1.00);\n' +           // realce de borda ciano, como o holoviewer oficial
        '  vec3 col = mix(bodyDark, bodyLit, diff);\n' +
        '  col += vec3(0.55, 0.78, 0.92) * spec * 0.18;\n' +     // iluminação especular leve
        '  col += rim * fres * uRim;\n' +                         // borda ciano (intensidade ajustável)
        '  col = (col - 0.5) * uContrast + 0.5;\n' +             // contraste
        '  col *= uBright;\n' +                                   // brilho
        '  float lum = dot(col, vec3(0.299, 0.587, 0.114));\n' + // saturação
        '  col = mix(vec3(lum), col, uSat);\n' +
        '  col = hueShift(col, uHue);\n' +                        // cor (matiz)
        '  gl_FragColor = vec4(max(col, 0.0), uOpacity);\n' +     // transparência (alpha)
        '}'
    });
  }

  // material X-Ray: faces aditivas e translúcidas (sem escrever profundidade) → acumulam onde há
  // estrutura interna, revelando o "esqueleto" da nave, como no holoviewer oficial.
  function xrayMaterial() {
    return new THREE.ShaderMaterial({
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,          // faces não se ocultam entre si → tudo acumula
      side: THREE.DoubleSide,
      vertexShader:
        'varying vec3 vN; varying vec3 vV;\n' +
        'void main(){ vN = normalize(normalMatrix * normal); vec4 mv = modelViewMatrix * vec4(position,1.0); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }',
      fragmentShader:
        'varying vec3 vN; varying vec3 vV;\n' +
        'void main(){\n' +
        '  vec3 N = normalize(vN); if (!gl_FrontFacing) N = -N; vec3 V = normalize(vV);\n' +
        '  float f = pow(1.0 - abs(dot(N, V)), 1.5);\n' +           // bordas mais intensas (fresnel)
        '  float a = 0.07 + f * 0.5;\n' +                           // alpha baixo nas faces, alto nas silhuetas
        '  vec3 col = mix(vec3(0.10, 0.45, 0.95), vec3(0.55, 0.85, 1.0), f);\n' +
        '  gl_FragColor = vec4(col * a, a);\n' +                    // aditivo: camadas sobrepostas iluminam
        '}'
    });
  }

  // ---------------- viewer ----------------
  function create(opts) {
    opts = opts || {};
    const PANEL_H = opts.height || 510;

    // DOM
    const el = document.createElement('div');
    el.className = 'rwx-holo3d';
    el.style.cssText = 'position:relative;width:100%;height:' + PANEL_H + 'px;background:#07141f;border:1px solid rgba(64,169,255,.2);border-radius:4px;overflow:hidden;';
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'display:block;width:100%;height:100%;cursor:grab;';
    el.appendChild(canvas);

    // barra de controles (canto superior direito)
    const bar = document.createElement('div');
    bar.style.cssText = 'position:absolute;top:8px;right:8px;display:flex;gap:6px;z-index:5;';
    // tooltip custom: o title nativo não aparece em fullscreen (fica fora do elemento em tela cheia)
    const tip = document.createElement('div');
    tip.style.cssText = 'position:absolute;z-index:6;display:none;pointer-events:none;background:rgba(7,20,31,.95);color:#cfe4f2;border:1px solid rgba(64,169,255,.4);border-radius:4px;padding:3px 7px;font:600 10px Electrolize,Arial,sans-serif;white-space:nowrap;box-shadow:0 2px 8px rgba(0,0,0,.5);';
    el.appendChild(tip);
    const showTip = (b) => { if (!b._tip) return; tip.textContent = b._tip; tip.style.display = 'block'; const br = b.getBoundingClientRect(), er = el.getBoundingClientRect(); tip.style.top = (br.bottom - er.top + 6) + 'px'; let lf = br.left - er.left + br.width / 2 - tip.offsetWidth / 2; lf = Math.max(4, Math.min(lf, el.clientWidth - tip.offsetWidth - 4)); tip.style.left = lf + 'px'; };
    const hideTip = () => { tip.style.display = 'none'; };
    // ícones SVG (stroke currentColor -> acompanham a cor do botão em hover/ativo)
    const svg = (inner) => '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:block;">' + inner + '</svg>';
    const mkBtn = (html, title) => {
      const b = document.createElement('button');
      b.innerHTML = html; b._tip = title;
      b.style.cssText = 'display:inline-flex;align-items:center;gap:4px;background:rgba(10,30,46,.75);color:#88c0d0;border:1px solid rgba(64,169,255,.35);border-radius:4px;padding:5px 8px;font:600 11px Electrolize,Arial,sans-serif;cursor:pointer;backdrop-filter:blur(2px);';
      b.onmouseenter = () => { b.style.color = '#40a9ff'; b.style.borderColor = '#40a9ff'; showTip(b); };
      b.onmouseleave = () => { b.style.color = b._active ? '#40a9ff' : '#88c0d0'; b.style.borderColor = b._active ? '#40a9ff' : 'rgba(64,169,255,.35)'; hideTip(); };
      bar.appendChild(b); return b;
    };
    const btnReset = mkBtn(svg('<circle cx="12" cy="12" r="9"/><line x1="12" y1="2.5" x2="12" y2="6"/><line x1="12" y1="18" x2="12" y2="21.5"/><line x1="2.5" y1="12" x2="6" y2="12"/><line x1="18" y1="12" x2="21.5" y2="12"/>'), 'Reset view'); // centralizar/enquadrar
    const btnRotate = mkBtn(svg('<polyline points="21 4 21 10 15 10"/><path d="M21 10a9 9 0 1 0-2.2 5.6"/>'), 'Toggle auto-rotate');
    const btnWire = mkBtn(svg('<path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.3 7 12 12 20.7 7"/><line x1="12" y1="22" x2="12" y2="12"/>'), 'Toggle wireframe');
    const btnXray = mkBtn(svg('<polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 12 12 17 22 12"/><polyline points="2 17 12 22 22 17"/>'), 'Toggle X-Ray');
    const btnMeas = mkBtn(svg('<rect x="2" y="9" width="20" height="6" rx="1"/><line x1="6.5" y1="9" x2="6.5" y2="12"/><line x1="11" y1="9" x2="11" y2="12"/><line x1="15.5" y1="9" x2="15.5" y2="12"/><line x1="20" y1="9" x2="20" y2="12"/>'), 'Toggle measurements');
    const btnGrid = mkBtn(svg('<rect x="3" y="3" width="18" height="18" rx="2"/><line x1="3" y1="9" x2="21" y2="9"/><line x1="3" y1="15" x2="21" y2="15"/><line x1="9" y1="3" x2="9" y2="21"/><line x1="15" y1="3" x2="15" y2="21"/>'), 'Toggle ground grid'); // plano circular em grade (chão)
    const btnStl = mkBtn(svg('<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>') + '<span style="font:600 11px Electrolize,Arial,sans-serif;">STL</span>', 'Download STL (for 3D printing)'); // exporta o modelo p/ impressão 3D
    const btnShot = mkBtn(svg('<path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/>'), 'Copy screenshot to clipboard'); // print do canvas (modelo + grid + medidas)
    const btnCfg = mkBtn(svg('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-2.7 1.1V21a2 2 0 0 1-4 0v-.1A1.6 1.6 0 0 0 9 19.4a1.6 1.6 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0-1.1-2.7H3a2 2 0 0 1 0-4h.1A1.6 1.6 0 0 0 4.6 9a1.6 1.6 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 1.8.3H9a1.6 1.6 0 0 0 1-1.5V3a2 2 0 0 1 4 0v.1a1.6 1.6 0 0 0 2.7 1.1l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0-.3 1.8V9a1.6 1.6 0 0 0 1.5 1H21a2 2 0 0 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1z"/>'), 'Model settings'); // painel de ajustes
    const btnFull = mkBtn(svg('<path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3M3 16v3a2 2 0 0 0 2 2h3m10 0h3a2 2 0 0 0 2-2v-3"/>'), 'Fullscreen');
    el.appendChild(bar);

    // ----- painel flutuante de configuração (abaixo da barra, canto superior direito) -----
    // Sliders ajustam uniforms do shader; valores salvos no localStorage e aplicados a TODOS os modelos.
    // Duplo-clique num slider volta ao padrão.
    const CFG_DEF = { bright: 1.0, contrast: 1.70, sat: 1.0, transp: 0.10, rim: 0.60, hue: 0 };
    const SLIDERS = [
      { key: 'bright', label: 'Brightness', min: 0.3, max: 2.0, step: 0.01 },
      { key: 'contrast', label: 'Contrast', min: 0.5, max: 2.0, step: 0.01 },
      { key: 'sat', label: 'Saturation', min: 0.0, max: 2.0, step: 0.01 },
      { key: 'transp', label: 'Transparency', min: 0.0, max: 0.85, step: 0.01 }, // opacidade = 1 - transp
      { key: 'rim', label: 'Edge glow', min: 0.0, max: 2.5, step: 0.01 },
      { key: 'hue', label: 'Color (hue)', min: 0, max: 360, step: 1 }            // rotação de matiz (graus)
    ];
    const cfg = Object.assign({}, CFG_DEF, lsGet(CFG_KEY) || {});
    // estilo dos sliders: trilho fino + bolinha ciano (padrão do projeto) — injetado uma vez
    if (!document.getElementById('rwx-holo-style')) {
      const st = document.createElement('style'); st.id = 'rwx-holo-style';
      st.textContent = '.rwx-holo-slider{-webkit-appearance:none;appearance:none;width:100%;height:3px;background:rgba(64,169,255,.25);border-radius:2px;outline:none;cursor:pointer;margin:4px 0;}' +
        '.rwx-holo-slider::-webkit-slider-thumb{-webkit-appearance:none;appearance:none;width:12px;height:12px;border-radius:50%;background:#40a9ff;border:2px solid #0a1e2e;box-shadow:0 0 4px rgba(64,169,255,.6);cursor:pointer;}' +
        '.rwx-holo-slider::-moz-range-thumb{width:12px;height:12px;border-radius:50%;background:#40a9ff;border:2px solid #0a1e2e;box-shadow:0 0 4px rgba(64,169,255,.6);cursor:pointer;}' +
        '.rwx-holo-slider::-moz-range-track{height:3px;background:rgba(64,169,255,.25);border-radius:2px;}';
      document.head.appendChild(st);
    }
    const cfgPanel = document.createElement('div');
    cfgPanel.style.cssText = 'position:absolute;top:44px;right:8px;z-index:4;display:none;width:220px;background:rgba(7,20,31,.7);border:1px solid rgba(64,169,255,.4);border-radius:6px;padding:10px 12px;backdrop-filter:blur(3px);box-shadow:0 6px 24px rgba(0,0,0,.55);font-family:Electrolize,Arial,sans-serif;';
    const cfgTitle = document.createElement('div');
    cfgTitle.textContent = 'Model settings';
    cfgTitle.style.cssText = 'color:#cfe8ff;font-size:12px;font-weight:700;letter-spacing:.5px;margin-bottom:9px;';
    cfgPanel.appendChild(cfgTitle);
    const cfgInputs = {}, cfgVals = {};
    SLIDERS.forEach(s => {
      const dec = s.step < 1 ? 2 : 0;                 // casas decimais conforme o passo
      const ws = (s.max - s.min) / 50;               // incremento do scroll (passo maior que o fino)
      const row = document.createElement('div'); row.style.cssText = 'margin-bottom:9px;';
      const head = document.createElement('div'); head.style.cssText = 'display:flex;justify-content:space-between;align-items:baseline;color:#9fc4dd;font-size:10px;margin-bottom:3px;';
      const lab = document.createElement('span'); lab.textContent = s.label;
      const val = document.createElement('span'); val.style.cssText = 'color:#40a9ff;font-weight:700;'; cfgVals[s.key] = val;
      head.appendChild(lab); head.appendChild(val);
      const inp = document.createElement('input'); inp.type = 'range'; inp.min = s.min; inp.max = s.max; inp.step = s.step; inp.value = cfg[s.key];
      inp.title = 'Double-click to reset · scroll to adjust'; inp.className = 'rwx-holo-slider';
      cfgInputs[s.key] = inp;
      const setVal = (v) => { v = Math.min(s.max, Math.max(s.min, v)); cfg[s.key] = v; inp.value = v; val.textContent = Number(v).toFixed(dec); applyCfg(); saveCfg(); };
      val.textContent = Number(cfg[s.key]).toFixed(dec);
      inp.addEventListener('input', () => setVal(parseFloat(inp.value)));
      inp.addEventListener('dblclick', () => setVal(CFG_DEF[s.key]));                 // 2 cliques: volta ao padrão
      inp.addEventListener('wheel', (e) => { e.preventDefault(); setVal(parseFloat(inp.value) + (e.deltaY < 0 ? ws : -ws)); }, { passive: false }); // scroll ajusta
      row.appendChild(head); row.appendChild(inp); cfgPanel.appendChild(row);
    });
    const cfgReset = document.createElement('button');
    cfgReset.textContent = 'Reset all';
    cfgReset.style.cssText = 'width:100%;margin-top:2px;background:rgba(10,30,46,.9);color:#88c0d0;border:1px solid rgba(64,169,255,.35);border-radius:4px;padding:5px;font:600 10px Electrolize,Arial,sans-serif;cursor:pointer;';
    cfgReset.onclick = () => { SLIDERS.forEach(s => { const d = s.step < 1 ? 2 : 0; cfg[s.key] = CFG_DEF[s.key]; cfgInputs[s.key].value = CFG_DEF[s.key]; cfgVals[s.key].textContent = Number(CFG_DEF[s.key]).toFixed(d); }); applyCfg(); saveCfg(); };
    cfgPanel.appendChild(cfgReset);
    el.appendChild(cfgPanel);

    // painel de dimensões (topo esquerdo) — valores REAIS do ship-matrix (metros)
    const dimsEl = document.createElement('div');
    dimsEl.style.cssText = 'position:absolute;top:8px;left:10px;z-index:3;font:600 11px Electrolize,Arial,sans-serif;line-height:1.55;color:#cfe4f2;text-shadow:0 1px 2px #000;pointer-events:none;';
    el.appendChild(dimsEl);

    // dica (rodapé)
    const hint = document.createElement('div');
    hint.textContent = 'Left-drag: rotate · Scroll: zoom · Right-drag: pan · Click: set pivot · Double-click: reset pivot';
    hint.style.cssText = 'position:absolute;left:0;right:0;bottom:6px;text-align:center;color:#5a7f98;font:11px Electrolize,Arial,sans-serif;pointer-events:none;z-index:2;';
    el.appendChild(hint);

    // loader / erro
    const loader = document.createElement('div');
    loader.style.cssText = 'position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;color:#88c0d0;font:bold 13px Electrolize,Arial,sans-serif;text-align:center;background:#07141f;z-index:4;';
    el.appendChild(loader);
    if (!document.getElementById('rwx-holo3d-style')) {
      const st = document.createElement('style'); st.id = 'rwx-holo3d-style';
      st.textContent = '@keyframes rwxHolo3dSpin{to{transform:rotate(360deg)}}';
      document.head.appendChild(st);
    }
    const SPIN = '<div style="width:34px;height:34px;border:3px solid rgba(64,169,255,.25);border-top-color:#40a9ff;border-radius:50%;animation:rwxHolo3dSpin .8s linear infinite;"></div>';
    const showLoader = (html) => { loader.style.display = 'flex'; loader.innerHTML = html || (SPIN + '<div>Loading 3D model…</div>'); };
    const hideLoader = () => { loader.style.display = 'none'; };

    // THREE
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: false });
    renderer.setClearColor(0x07141f, 1);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 1e6);
    let mesh = null, wire = false, xray = false, autoRotate = true, currentShip = null; // auto-rotação ligada por padrão
    let matSolid = holoMaterial(false), matWire = holoMaterial(true), matXray = xrayMaterial();
    const currentMat = () => xray ? matXray : (wire ? matWire : matSolid);
    // material do pré-pass de profundidade (escreve só profundidade, sem cor) — usado no modo translúcido
    const depthMat = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide });
    const isTranspMode = () => (1 - cfg.transp) < 0.999; // há transparência?
    // no modo translúcido o material não escreve profundidade (o pré-pass cuida disso) e usa alpha
    function updateDepthPrepass() {
      const t = isTranspMode();
      [matSolid, matWire].forEach(m => { m.transparent = t; m.depthWrite = !t; m.side = THREE.DoubleSide; m.needsUpdate = true; });
      needsRender = true;
    }

    // aplica as configurações do painel aos materiais sólido/wireframe (X-Ray tem visual próprio)
    function saveCfg() { lsSet(CFG_KEY, cfg); }
    function applyCfg() {
      const op = 1 - cfg.transp;                 // transparência -> opacidade
      [matSolid, matWire].forEach(m => {
        if (!m || !m.uniforms) return;
        m.uniforms.uBright.value = cfg.bright; m.uniforms.uContrast.value = cfg.contrast;
        m.uniforms.uSat.value = cfg.sat; m.uniforms.uRim.value = cfg.rim; m.uniforms.uOpacity.value = op;
        m.uniforms.uHue.value = cfg.hue * Math.PI / 180; // graus -> radianos
        m.needsUpdate = true;
      });
      needsRender = true;
    }

    // ----- medidas / dimensões -----
    const COL_L = '#40a9ff', COL_B = '#4ade80', COL_H = '#fbbf24'; // comprimento / largura / altura
    let measureGroup = null, showMeasure = true;
    let gridGroup = null, showGrid = true; // plano circular em grade (chão), visível por padrão
    const fmt = (v) => { const n = parseFloat(v); return isFinite(n) ? (n >= 100 ? n.toFixed(0) : n.toFixed(1)) + ' m' : '—'; };
    function updateDims(ship) {
      const row = (c, label, v) => '<div><span style="display:inline-block;width:11px;height:2px;background:' + c + ';vertical-align:middle;margin-right:6px;"></span>' + label + ': ' + fmt(v) + '</div>';
      dimsEl.innerHTML = row(COL_L, 'Length', ship && ship.length) + row(COL_B, 'Beam', ship && ship.beam) + row(COL_H, 'Height', ship && ship.height);
    }
    function makeLabel(text, colorHex) {
      const c = document.createElement('canvas'); c.width = 256; c.height = 64;
      const ctx = c.getContext('2d'); ctx.font = 'bold 36px Arial'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillStyle = colorHex; ctx.fillText(text, 128, 34);
      const tex = new THREE.CanvasTexture(c); tex.minFilter = THREE.LinearFilter;
      const spr = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false }));
      spr.userData.aspect = 256 / 64; return spr;
    }
    function disposeGroup(g) { g.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material) { if (o.material.map) o.material.map.dispose(); o.material.dispose(); } }); }
    // 3 retas de medida ao lado do modelo (comprimento/largura/altura), com ticks e rótulos em metros
    function buildMeasure(geo, ship) {
      if (measureGroup) { scene.remove(measureGroup); disposeGroup(measureGroup); measureGroup = null; }
      geo.computeBoundingBox(); const bb = geo.boundingBox;
      const hx = (bb.max.x - bb.min.x) / 2, hy = (bb.max.y - bb.min.y) / 2, hz = (bb.max.z - bb.min.z) / 2; // modelo centralizado
      const maxE = Math.max(hx, hy, hz) * 2;
      const off = 1.14, tick = maxE * 0.015, lsz = maxE * 0.06;
      const V = (x, y, z) => new THREE.Vector3(x, y, z);
      const mkLine = (pts, color) => new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.9 }));
      const g = new THREE.Group();
      const lx = -hx * off, by = -hy, fz = hz * off;
      // comprimento (eixo Z) — à esquerda, embaixo
      g.add(mkLine([V(lx, by, -hz), V(lx, by, hz)], 0x40a9ff));
      g.add(mkLine([V(lx - tick, by, -hz), V(lx + tick, by, -hz)], 0x40a9ff));
      g.add(mkLine([V(lx - tick, by, hz), V(lx + tick, by, hz)], 0x40a9ff));
      // largura/beam (eixo X) — na frente, embaixo
      g.add(mkLine([V(-hx, by, fz), V(hx, by, fz)], 0x4ade80));
      g.add(mkLine([V(-hx, by - tick, fz), V(-hx, by + tick, fz)], 0x4ade80));
      g.add(mkLine([V(hx, by - tick, fz), V(hx, by + tick, fz)], 0x4ade80));
      // altura (eixo Y) — na quina esquerda-frente
      g.add(mkLine([V(lx, -hy, fz), V(lx, hy, fz)], 0xfbbf24));
      g.add(mkLine([V(lx - tick, -hy, fz), V(lx + tick, -hy, fz)], 0xfbbf24));
      g.add(mkLine([V(lx - tick, hy, fz), V(lx + tick, hy, fz)], 0xfbbf24));
      // rótulos (valores reais em metros)
      const addLabel = (text, colorHex, pos) => { const s = makeLabel(text, colorHex); s.position.copy(pos); s.scale.set(lsz * s.userData.aspect, lsz, 1); g.add(s); };
      addLabel(fmt(ship && ship.length), COL_L, V(lx - tick * 3, by, 0));
      addLabel(fmt(ship && ship.beam), COL_B, V(0, by - tick * 3, fz));
      addLabel(fmt(ship && ship.height), COL_H, V(lx - tick * 3, 0, fz));
      g.visible = showMeasure;
      measureGroup = g; scene.add(g);
    }

    // plano circular em grade abaixo da nave (simula o chão), com as bordas esmaecidas via shader
    function buildGrid(geo) {
      if (gridGroup) { scene.remove(gridGroup); disposeGroup(gridGroup); gridGroup = null; }
      geo.computeBoundingBox(); const bb = geo.boundingBox;
      const hx = (bb.max.x - bb.min.x) / 2, hz = (bb.max.z - bb.min.z) / 2;
      const R = Math.max(hx, hz) * 1.6;        // "raio" da extensão do plano, um pouco maior que a nave
      const div = 24, step = (2 * R) / div;    // grade quadrada; o shader recorta num contorno circular
      const pts = [];
      for (let i = 0; i <= div; i++) {
        const c = -R + i * step;
        pts.push(c, 0, -R, c, 0, R);           // linhas paralelas ao eixo Z
        pts.push(-R, 0, c, R, 0, c);           // linhas paralelas ao eixo X
      }
      const gg = new THREE.BufferGeometry(); gg.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      // shader: alpha cai com o raio (centro nítido, borda esmaecida)
      const mat = new THREE.ShaderMaterial({
        transparent: true, depthWrite: false,
        uniforms: { uR: { value: R }, uColor: { value: new THREE.Color(0x3fa7e0) } },
        vertexShader: 'varying vec2 vP;\nvoid main(){ vP = position.xz; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
        fragmentShader: 'uniform float uR; uniform vec3 uColor; varying vec2 vP;\nvoid main(){ float vR = length(vP) / uR; float a = (1.0 - smoothstep(0.45, 1.0, vR)) * 0.55; if (a <= 0.001) discard; gl_FragColor = vec4(uColor, a); }'
      });
      const grp = new THREE.Group(); grp.add(new THREE.LineSegments(gg, mat));
      grp.renderOrder = -1;          // desenha antes do modelo translúcido -> aparece através dele
      grp.position.y = bb.min.y - (bb.max.y - bb.min.y) * 0.02; // logo abaixo da nave
      grp.visible = showGrid;
      gridGroup = grp; scene.add(grp);
    }

    // controles de órbita (coords esféricas em torno de target)
    const target = new THREE.Vector3(0, 0, 0);
    let theta = -0.5, phi = 1.15, radius = 100, baseRadius = 100;
    let needsRender = true, token = 0, disposed = false, anim = null;

    // anima o centro de órbita (target) de um ponto a outro com easing
    function animateTargetTo(dest) { anim = { from: target.clone(), to: dest.clone(), t0: performance.now(), dur: 420 }; }

    function applyCamera() {
      const sp = Math.max(0.08, Math.min(Math.PI - 0.08, phi));
      phi = sp;
      camera.position.set(
        target.x + radius * Math.sin(phi) * Math.cos(theta),
        target.y + radius * Math.cos(phi),
        target.z + radius * Math.sin(phi) * Math.sin(theta)
      );
      camera.lookAt(target);
      needsRender = true;
    }

    function frameModel(geo) {
      const r = (geo.boundingSphere && geo.boundingSphere.radius) || 100;
      baseRadius = r / Math.sin((camera.fov * Math.PI / 180) / 2) * 1.15;
      radius = baseRadius; theta = -0.5; phi = 1.12; target.set(0, 0, 0); anim = null;
      camera.near = r * 0.01; camera.far = r * 100; camera.updateProjectionMatrix();
      applyCamera();
    }

    function resize() {
      const w = el.clientWidth || 1, h = el.clientHeight || 1;
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.setSize(w, h, false);
      camera.aspect = w / h; camera.updateProjectionMatrix();
      needsRender = true;
    }
    const ro = new ResizeObserver(resize); ro.observe(el);

    // input (arraste = girar/pan; clique LMB = define o centro de órbita; duplo-clique = restaura o centro)
    const raycaster = new THREE.Raycaster();
    let dragging = false, panning = false, lx = 0, ly = 0, downX = 0, downY = 0, moved = false, wasLMB = false, clickTimer = null;
    function setCenterAt(cx, cy) {
      if (!mesh) return;
      const rect = canvas.getBoundingClientRect();
      const ndc = new THREE.Vector2(((cx - rect.left) / rect.width) * 2 - 1, -((cy - rect.top) / rect.height) * 2 + 1);
      raycaster.setFromCamera(ndc, camera);
      const hits = raycaster.intersectObject(mesh, true);
      if (hits.length) animateTargetTo(hits[0].point); // o ponto clicado vira o novo pivô (com animação)
    }
    function restoreCenter() { animateTargetTo(new THREE.Vector3(0, 0, 0)); } // volta o centro ao padrão (com animação)
    canvas.addEventListener('mousedown', (e) => {
      if (e.button === 2) { panning = true; wasLMB = false; } else { dragging = true; wasLMB = (e.button === 0); }
      lx = e.clientX; ly = e.clientY; downX = e.clientX; downY = e.clientY; moved = false;
      canvas.style.cursor = 'grabbing'; e.preventDefault();
    });
    const onMove = (e) => {
      if (!dragging && !panning) return;
      const dx = e.clientX - lx, dy = e.clientY - ly; lx = e.clientX; ly = e.clientY;
      if (Math.abs(e.clientX - downX) + Math.abs(e.clientY - downY) > 4) moved = true; // diferencia clique de arraste
      if (panning) {
        const panScale = radius * 0.0018;
        const right = new THREE.Vector3().setFromMatrixColumn(camera.matrix, 0);
        const up = new THREE.Vector3().setFromMatrixColumn(camera.matrix, 1);
        target.addScaledVector(right, -dx * panScale);
        target.addScaledVector(up, dy * panScale);
      } else {
        if (autoRotate) setRotate(false); // girar manualmente desliga a auto-rotação
        theta += dx * 0.01; phi -= dy * 0.01; // horizontal não-invertido
      }
      applyCamera();
    };
    const onUp = (e) => {
      const wasDragging = dragging, lmb = wasLMB;
      dragging = panning = false; wasLMB = false; canvas.style.cursor = 'grab';
      if (wasDragging && lmb && !moved) { // clique LMB sem arraste
        if (clickTimer) { clearTimeout(clickTimer); clickTimer = null; restoreCenter(); } // 2º clique rápido = restaura centro
        else { const cx = e.clientX, cy = e.clientY; clickTimer = setTimeout(() => { clickTimer = null; setCenterAt(cx, cy); }, 250); } // 1 clique = define centro
      }
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      radius *= (e.deltaY > 0 ? 1.1 : 0.9);
      radius = Math.max(baseRadius * 0.05, Math.min(baseRadius * 5, radius)); // permite aproximar bem mais
      applyCamera();
    }, { passive: false });

    // botões
    btnReset.onclick = () => { if (mesh) frameModel(mesh.geometry); };
    btnCfg.onclick = () => { // abre/fecha o painel de configuração
      const show = cfgPanel.style.display === 'none';
      cfgPanel.style.display = show ? 'block' : 'none';
      btnCfg._active = show; btnCfg.style.color = show ? '#40a9ff' : '#88c0d0'; btnCfg.style.borderColor = show ? '#40a9ff' : 'rgba(64,169,255,.35)';
    };
    applyCfg(); // aplica as configurações salvas (válidas p/ todos os modelos)
    // screenshot -> área de transferência. O print é só do canvas (modelo + grid + medidas conforme
    // habilitados); botões, painéis e rodapé são overlays DOM e ficam naturalmente de fora.
    btnShot.onclick = async () => {
      const orig = btnShot.innerHTML;
      const prevPR = renderer.getPixelRatio();
      try {
        // renderiza em alta resolução (supersampling) p/ um print nítido
        const w = el.clientWidth || 1, h = el.clientHeight || 1;
        const scale = Math.max(1, Math.min(3, 4096 / w, 4096 / h));
        renderer.setPixelRatio(scale); renderer.setSize(w, h, false);
        camera.aspect = w / h; camera.updateProjectionMatrix();
        renderScene();
        const bw = canvas.width, bh = canvas.height;     // buffer real (w*scale)
        const out = document.createElement('canvas'); out.width = bw; out.height = bh;
        const g = out.getContext('2d');
        g.drawImage(canvas, 0, 0, bw, bh);               // copia o render (síncrono, buffer válido)
        // sobrepõe a legenda de métricas (topo esquerdo) — é DOM, não entra no canvas WebGL; só se habilitada
        if (showMeasure && currentShip) {
          const rows = [[COL_L, 'Length', currentShip.length], [COL_B, 'Beam', currentShip.beam], [COL_H, 'Height', currentShip.height]];
          const s = scale, x = 10 * s; let y = 16 * s;
          g.save(); g.textBaseline = 'middle'; g.textAlign = 'left'; g.font = '600 ' + (11 * s) + 'px Electrolize, Arial, sans-serif';
          rows.forEach(([c, label, v]) => {
            g.shadowColor = 'transparent'; g.fillStyle = c; g.fillRect(x, y - s, 11 * s, 2 * s);        // traço colorido
            g.fillStyle = '#cfe4f2'; g.shadowColor = '#000'; g.shadowOffsetY = s; g.shadowBlur = 2 * s; // texto com sombra
            g.fillText(label + ': ' + fmt(v), x + 17 * s, y);
            y += 17 * s;
          });
          g.restore();
        }
        // rodapé do PRINT (só na imagem): nome da nave ao centro (destacado) + link curto à direita
        {
          const s = scale, by = bh - 14 * s;
          g.save();
          g.textBaseline = 'alphabetic'; g.shadowColor = '#000'; g.shadowBlur = 3 * s; g.shadowOffsetY = s;
          const nm = (currentShip && currentShip.name) ? currentShip.name : '';
          if (nm) { // nome completo da nave, centralizado e em destaque
            g.textAlign = 'center'; g.font = '700 ' + (18 * s) + 'px Electrolize, Arial, sans-serif'; g.fillStyle = '#eaf6ff';
            g.fillText(nm, bw / 2, by);
          }
          // link curto para a extensão, alinhado à direita
          g.textAlign = 'right'; g.font = '700 ' + (13 * s) + 'px Electrolize, Arial, sans-serif'; g.fillStyle = '#8fd0ff';
          g.fillText('rwx.tools/shipviewer', bw - 14 * s, by);
          g.restore();
        }
        const blob = await new Promise(res => out.toBlob(res, 'image/png'));
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        btnShot.textContent = '✓';
      } catch (e) { console.warn('Screenshot falhou:', e); btnShot.textContent = '✕'; }
      renderer.setPixelRatio(prevPR); resize();          // restaura a resolução normal de tela
      setTimeout(() => { btnShot.innerHTML = orig; }, 1000);
    };
    const styleBtn = (b, on) => { b._active = on; b.style.color = on ? '#40a9ff' : '#88c0d0'; b.style.borderColor = on ? '#40a9ff' : 'rgba(64,169,255,.35)'; };
    function applyMat() { // wireframe e X-Ray são mutuamente exclusivos
      styleBtn(btnWire, wire); styleBtn(btnXray, xray);
      if (mesh) mesh.material = currentMat();
      updateDepthPrepass(); // X-Ray desliga o pre-pass
      needsRender = true;
    }
    btnWire.onclick = () => { wire = !wire; if (wire) xray = false; applyMat(); };
    btnXray.onclick = () => { xray = !xray; if (xray) wire = false; applyMat(); };
    function setRotate(v) { autoRotate = v; btnRotate._active = v; btnRotate.style.color = v ? '#40a9ff' : '#88c0d0'; btnRotate.style.borderColor = v ? '#40a9ff' : 'rgba(64,169,255,.35)'; needsRender = true; }
    btnRotate.onclick = () => setRotate(!autoRotate);
    setRotate(true); // liga a auto-rotação e deixa o botão ativo por padrão
    btnMeas._active = true; btnMeas.style.color = COL_L; btnMeas.style.borderColor = COL_L;
    btnMeas.onclick = () => {
      showMeasure = !showMeasure; btnMeas._active = showMeasure;
      btnMeas.style.color = showMeasure ? '#40a9ff' : '#88c0d0'; btnMeas.style.borderColor = showMeasure ? '#40a9ff' : 'rgba(64,169,255,.35)';
      if (measureGroup) measureGroup.visible = showMeasure;
      dimsEl.style.display = showMeasure ? 'block' : 'none';
      needsRender = true;
    };
    btnGrid._active = true; btnGrid.style.color = '#40a9ff'; btnGrid.style.borderColor = '#40a9ff'; // grid ativo por padrão
    btnGrid.onclick = () => {
      showGrid = !showGrid; btnGrid._active = showGrid;
      btnGrid.style.color = showGrid ? '#40a9ff' : '#88c0d0'; btnGrid.style.borderColor = showGrid ? '#40a9ff' : 'rgba(64,169,255,.35)';
      if (gridGroup) gridGroup.visible = showGrid;
      needsRender = true;
    };
    btnFull.onclick = () => {
      if (document.fullscreenElement === el) { if (document.exitFullscreen) document.exitFullscreen(); }
      else { (el.requestFullscreen || el.webkitRequestFullscreen || function () {}).call(el); }
    };
    const onFsChange = () => {
      const fs = document.fullscreenElement === el;
      el.style.height = fs ? '100%' : (PANEL_H + 'px'); // tela cheia: ocupa todo o viewport
      btnFull._active = fs; btnFull.style.color = fs ? '#40a9ff' : '#88c0d0'; btnFull.style.borderColor = fs ? '#40a9ff' : 'rgba(64,169,255,.35)';
      setTimeout(resize, 0);
    };
    document.addEventListener('fullscreenchange', onFsChange);

    // ----- exportação STL (impressão 3D) -----
    // Gera um STL BINÁRIO a partir da BufferGeometry do modelo (posições + índices), calculando a
    // normal de cada face. Escala para metros reais quando o comprimento da nave é conhecido
    // (eixo Z = Length), de modo que 1 unidade STL = 1 m ≈ 1 mm no slicer (tamanho inicial sensato).
    function geometryToStlBinary(geo, scale) {
      const pos = geo.getAttribute('position'); if (!pos) return null;
      const idx = geo.getIndex();
      const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
      const buf = new ArrayBuffer(84 + triCount * 50);
      const dv = new DataView(buf);
      const tag = 'RWX Ship Viewer - STL export';
      for (let i = 0; i < tag.length && i < 80; i++) dv.setUint8(i, tag.charCodeAt(i) & 0xff);
      dv.setUint32(80, triCount, true);
      let off = 84;
      const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), cb = new THREE.Vector3(), ab = new THREE.Vector3();
      const getV = (i, v) => v.set(pos.getX(i) * scale, pos.getY(i) * scale, pos.getZ(i) * scale);
      for (let t = 0; t < triCount; t++) {
        const i0 = idx ? idx.getX(t * 3) : t * 3, i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1, i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
        getV(i0, a); getV(i1, b); getV(i2, c);
        cb.subVectors(c, b); ab.subVectors(a, b); cb.cross(ab); cb.normalize(); // normal da face
        dv.setFloat32(off, cb.x, true); dv.setFloat32(off + 4, cb.y, true); dv.setFloat32(off + 8, cb.z, true); off += 12;
        dv.setFloat32(off, a.x, true); dv.setFloat32(off + 4, a.y, true); dv.setFloat32(off + 8, a.z, true); off += 12;
        dv.setFloat32(off, b.x, true); dv.setFloat32(off + 4, b.y, true); dv.setFloat32(off + 8, b.z, true); off += 12;
        dv.setFloat32(off, c.x, true); dv.setFloat32(off + 4, c.y, true); dv.setFloat32(off + 8, c.z, true); off += 12;
        dv.setUint16(off, 0, true); off += 2; // attribute byte count
      }
      return buf;
    }
    btnStl.onclick = () => {
      if (!mesh || !mesh.geometry) return;
      const geo = mesh.geometry;
      // escala p/ metros reais: Length mapeia o eixo Z (ver buildMeasure); fallback = unidades do modelo
      geo.computeBoundingBox(); const bb = geo.boundingBox;
      const zExt = bb.max.z - bb.min.z;
      const len = currentShip && parseFloat(currentShip.length);
      const scale = (isFinite(len) && len > 0 && zExt > 0) ? (len / zExt) : 1;
      const prev = btnStl.innerHTML; btnStl.textContent = '…'; // feedback durante o export (preserva o ícone)
      try {
        const buf = geometryToStlBinary(geo, scale);
        if (!buf) { btnStl.innerHTML = prev; return; }
        const name = ((currentShip && currentShip.name) || 'ship').replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '') || 'ship';
        const blob = new Blob([buf], { type: 'model/stl' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a'); a.href = url; a.download = name + '.stl';
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 2000);
      } catch (e) { console.warn('STL export falhou:', e); }
      btnStl.innerHTML = prev;
    };

    // loop de render (só desenha quando necessário e quando visível)
    let paused = false;
    // getClientRects: true p/ elementos visíveis (inclui fullscreen position:fixed), false p/ display:none ou fora do DOM
    function visible() { return !disposed && el.isConnected && el.getClientRects().length > 0; }
    function tick() {
      if (disposed) return;
      requestAnimationFrame(tick);
      if (paused || !visible()) return;
      if (anim) { // animação do centro de órbita
        const k = Math.min(1, (performance.now() - anim.t0) / anim.dur);
        const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2; // easeInOutQuad
        target.lerpVectors(anim.from, anim.to, e); applyCamera();
        if (k >= 1) anim = null;
      }
      if (autoRotate) { theta += 0.0008; applyCamera(); } // bem mais lento
      if (needsRender) { needsRender = false; renderScene(); }
    }
    // render do modelo translúcido em 3 passadas -> vidro liso, sem pontinhos e sem flicker, deixando
    // ver o grid/fundo através: (A) cena sem o modelo; (B) pré-pass de profundidade do modelo;
    // (C) modelo translúcido só na camada mais próxima (depthWrite off + teste LEQUAL do pré-pass).
    function renderScene() {
      const transp = mesh && isTranspMode() && !xray && !wire;
      if (!transp) { renderer.render(scene, camera); return; }
      const gV = gridGroup && gridGroup.visible, mV = measureGroup && measureGroup.visible;
      mesh.visible = false; renderer.autoClear = true; renderer.render(scene, camera); // A: fundo (grid/medidas)
      mesh.visible = true;
      if (gridGroup) gridGroup.visible = false; if (measureGroup) measureGroup.visible = false;
      renderer.autoClear = false;
      const realMat = mesh.material;
      mesh.material = depthMat; renderer.render(scene, camera); // B: só profundidade do modelo
      mesh.material = realMat; renderer.render(scene, camera);  // C: cor translúcida (camada única)
      renderer.autoClear = true;
      if (gridGroup) gridGroup.visible = gV; if (measureGroup) measureGroup.visible = mV;
    }
    requestAnimationFrame(tick);

    // carrega a nave
    async function loadShip(ship) {
      const myToken = ++token;
      currentShip = ship;        // guarda p/ nome do arquivo STL e escala em metros reais
      showLoader();
      // deixa o spinner pintar antes do decode bloqueante
      await new Promise(r => setTimeout(r, 16));
      try {
        const ctmUrl = await resolveCtmUrl(ship);
        if (myToken !== token) return; // outra nave assumiu
        const geo = await loadGeometry(ctmUrl);
        if (myToken !== token) { geo.dispose(); return; }
        if (mesh) { scene.remove(mesh); mesh.geometry.dispose(); }
        mesh = new THREE.Mesh(geo, currentMat());
        scene.add(mesh);
        updateDepthPrepass();   // aplica side/depthWrite conforme a transparência atual
        frameModel(geo);
        buildMeasure(geo, ship);  // 3 retas de medida ao lado do modelo
        buildGrid(geo);           // plano circular em grade (chão)
        updateDims(ship);         // painel de dimensões (topo esquerdo)
        resize();
        hideLoader();
      } catch (err) {
        if (myToken !== token) return;
        showLoader('<div style="line-height:1.7;max-width:420px;">Couldn\'t load the 3D model.<br>' +
          '<span style="font-size:11px;color:#7fa8c4;">' + (err && err.message ? String(err.message).replace(/</g, '&lt;') : 'Error') + '</span><br>' +
          '<button id="rwx-h3d-retry" style="margin-top:8px;background:rgba(64,169,255,.15);color:#40a9ff;border:1px solid rgba(64,169,255,.5);border-radius:5px;padding:6px 14px;font:bold 12px inherit;cursor:pointer;">↻ Retry</button>' +
          '<a href="' + RSI + ship.url + '" target="_blank" style="color:#40a9ff;margin-left:10px;">Open the ship page ↗</a></div>');
        const rb = loader.querySelector('#rwx-h3d-retry'); if (rb) rb.onclick = () => loadShip(ship);
      }
    }

    function dispose() {
      disposed = true;
      try { window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); document.removeEventListener('fullscreenchange', onFsChange); } catch (e) {}
      try { if (document.fullscreenElement === el && document.exitFullscreen) document.exitFullscreen(); } catch (e) {}
      try { ro.disconnect(); } catch (e) {}
      try { if (mesh) { scene.remove(mesh); mesh.geometry.dispose(); } } catch (e) {}
      try { depthMat.dispose(); } catch (e) {}
      try { if (measureGroup) { scene.remove(measureGroup); disposeGroup(measureGroup); } } catch (e) {}
      try { if (gridGroup) { scene.remove(gridGroup); disposeGroup(gridGroup); } } catch (e) {}
      try { matSolid.dispose(); matWire.dispose(); matXray.dispose(); } catch (e) {}
      try { renderer.dispose(); renderer.forceContextLoss(); } catch (e) {}
    }

    resize();
    return {
      el,
      loadShip,
      show() { paused = false; needsRender = true; setTimeout(() => { resize(); }, 0); },
      pause() { paused = true; },
      dispose
    };
  }

  window.RWXHolo3D = { create, resolveCtmUrl, resolvePhotos, loadGeometry };
})();
