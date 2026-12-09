// scwiki-api.js - Gerenciador da Star Citizen Wiki API (dados extraídos dos arquivos do jogo) com cache
// Substitui o UEX como fonte principal de specs/preços/componentes. Mesma interface pública do
// UEXVehiclesAPI, então vira drop-in: o ship-viewer.js continua chamando uexAPI.getXxx() igual.
//
// Fonte: https://api.star-citizen.wiki  (game-extracted, fixado por patch, CORS liberado, sem token)
// - /api/vehicles           -> índice JÁ traz tudo (msrp, warbond, uex_prices, specs, images, shipmatrix_name)
// - /api/vehicles/{slug}?include=components,ports -> loadout detalhado (sob demanda)

(function() {
  'use strict';

  const SCWIKI_BASE = 'https://api.star-citizen.wiki/api';
  const PAGE_LIMIT = 50;                        // a API limita a 50/página; o loop segue meta.last_page
  const CACHE_KEY = 'rwx_scwiki_vehicles_cache_v2'; // v2: inclui hull_hp/shield_hp/quantum_fuel/hydrogen_fuel
  const CACHE_DURATION_7D = 7 * 24 * 60 * 60 * 1000; // specs só mudam por patch -> cache longo

  /* ================= CACHE (localStorage, igual ao padrão do UEX) ================= */
  class SCWikiCache {
    constructor(cacheKey, duration) {
      this.cacheKey = cacheKey;
      this.duration = duration;
      this.data = null;
      this.timestamp = null;
      this.loadFromStorage();
    }
    loadFromStorage() {
      try {
        const cached = localStorage.getItem(this.cacheKey);
        if (cached) { const p = JSON.parse(cached); this.data = p.data; this.timestamp = p.timestamp; }
      } catch (e) { console.warn('Erro ao ler cache SC Wiki:', e); }
    }
    saveToStorage() {
      try { localStorage.setItem(this.cacheKey, JSON.stringify({ data: this.data, timestamp: this.timestamp })); }
      catch (e) { console.warn('Erro ao salvar cache SC Wiki (cota?):', e); }
    }
    isValid() { return this.data && this.timestamp && (Date.now() - this.timestamp) < this.duration; }
    get() { return this.isValid() ? this.data : null; }
    set(data) { this.data = data; this.timestamp = Date.now(); this.saveToStorage(); }
    clear() { this.data = null; this.timestamp = null; try { localStorage.removeItem(this.cacheKey); } catch (e) {} }
  }

  /* ================= HELPERS DE NORMALIZAÇÃO ================= */
  // Campos localizados da SC Wiki vêm como {en_EN, de_DE, ...}; pega o inglês.
  function loc(v) {
    if (v && typeof v === 'object') return v.en_EN || v.en || Object.values(v)[0] || '';
    return v || '';
  }
  // Normaliza nome p/ matching (minúsculo, sem hífen/underscore, espaços colapsados).
  function norm(s) {
    return (s || '').toString().toLowerCase().trim().replace(/[-_]/g, ' ').replace(/\s+/g, ' ');
  }
  // Mapeia tamanho da nave -> pad (aproximado; a SC Wiki não traz o pad diretamente).
  function padFromSize(sizeStr, sizeClass) {
    const byName = { vehicle: 'XXS', snub: 'XS', small: 'S', medium: 'M', large: 'L', capital: 'XL' };
    const byClass = { 1: 'XXS', 2: 'S', 3: 'M', 4: 'L', 5: 'XL' };
    return byName[norm(sizeStr)] || byClass[sizeClass] || '';
  }

  /* ================= API PRINCIPAL ================= */
  class SCWikiVehiclesAPI {
    constructor() {
      this.cache = new SCWikiCache(CACHE_KEY, CACHE_DURATION_7D);
      this.byName = null;        // Map nome-normalizado -> registro "slim"
      // Maps esperados pelo ship-viewer.js (fetchPricesUEX/fetchAUECPricesUEX checam .size):
      this.pricesMap = null;      // naves com preço USD (msrp/warbond)
      this.auecPricesMap = null;  // naves com preço aUEC
      this.detailCache = {};      // cache em memória (sessão) p/ componentes detalhados
    }

    /* ---------- extração "slim": só os campos que usamos (cabe no localStorage) ---------- */
    _slim(v) {
      // aUEC: menor preço de compra + todas as localizações (vem de uex_prices.purchase)
      const purchase = (v.uex_prices && Array.isArray(v.uex_prices.purchase)) ? v.uex_prices.purchase : [];
      let auecMin = null, auecTerminal = null;
      const auecLocations = [];
      purchase.forEach(p => {
        if (!p || !p.price_buy) return;
        const terminal = p.terminal_name || (p.starmap_location && p.starmap_location.name) || 'Unknown';
        auecLocations.push({ terminal: terminal, price: p.price_buy, updated: p.date_updated || null });
        if (auecMin === null || p.price_buy < auecMin) { auecMin = p.price_buy; auecTerminal = terminal; }
      });

      // container sizes a partir das cargo grids (maior caixa aceita por grid)
      let containerSizes = '';
      if (Array.isArray(v.cargo_grids)) {
        const set = [...new Set(v.cargo_grids.map(g => g && g.max_scu_box).filter(Boolean))].sort((a, b) => a - b);
        containerSizes = set.join(',');
      }

      // imagens (star-citizen.tools) -> string separada por vírgula, como o UEX url_photos
      const images = Array.isArray(v.images)
        ? v.images.map(i => (i && (i.original_url || i.thumbnail_url)) || null).filter(Boolean)
        : [];

      const sizeStr = loc(v.size);
      return {
        name: v.shipmatrix_name || v.name,
        shipmatrix_name: v.shipmatrix_name || null,
        game_name: v.game_name || null,
        slug: v.slug || null,
        // preços
        msrp: (typeof v.msrp === 'number') ? v.msrp : null,              // USD (dólares)
        warbond: (typeof v.warbond_price === 'number') ? v.warbond_price : null,
        auec_min: auecMin,
        auec_terminal: auecTerminal,
        auec_locations: auecLocations,
        // specs
        cargo: (typeof v.cargo_capacity === 'number') ? v.cargo_capacity : null,
        crew: v.crew || null,
        size: sizeStr,
        size_class: v.size_class || null,
        container_sizes: containerSizes,
        pad_type: padFromSize(sizeStr, v.size_class),
        manufacturer: (v.manufacturer && v.manufacturer.name) || null,
        production_status: loc(v.production_status),
        role: loc(v.role),
        type: loc(v.type),
        // specs de combate/combustível (a Ship Matrix da RSI devolve vazio; preenchemos daqui)
        hull_hp: (typeof v.health === 'number') ? Math.round(v.health) : null,
        shield_hp: (typeof v.shield_hp === 'number') ? Math.round(v.shield_hp) : null,
        quantum_fuel: (v.quantum && typeof v.quantum.quantum_fuel_capacity === 'number') ? v.quantum.quantum_fuel_capacity : null,
        hydrogen_fuel: (v.fuel && typeof v.fuel.capacity === 'number') ? v.fuel.capacity : null,
        // mídia / links
        url_photos: images.join(','),
        url_store: v.pledge_url || null,
        version: v.version || null
      };
    }

    /* ---------- busca o índice completo paginado -> array de registros slim ---------- */
    async _fetchAll() {
      console.log('🌐 Buscando veículos da Star Citizen Wiki API...');
      const all = [];
      let page = 1, lastPage = 1;
      do {
        const resp = await fetch(`${SCWIKI_BASE}/vehicles?limit=${PAGE_LIMIT}&page=${page}`);
        if (!resp.ok) { console.error(`❌ SC Wiki HTTP ${resp.status} na página ${page}`); break; }
        const json = await resp.json();
        (json.data || []).forEach(v => all.push(this._slim(v)));
        lastPage = (json.meta && json.meta.last_page) || 1;
        page++;
      } while (page <= lastPage && page <= 20); // trava de segurança
      console.log(`✅ ${all.length} veículos carregados da SC Wiki (${lastPage} página(s))`);
      return all;
    }

    /* ---------- índice de nomes com preferência pela variante "principal" ---------- */
    _buildIndex(slimList) {
      this.byName = new Map();
      const better = (cand, existing) => {
        if (!existing) return true;
        // prefere quem tem preço (evita variantes display/AI sem dados)
        const score = r => (r.msrp != null ? 2 : 0) + (r.auec_min != null ? 1 : 0);
        return score(cand) > score(existing);
      };
      // Maps de preço (o ship-viewer checa .size p/ decidir se mostra preços/locais aUEC)
      this.pricesMap = new Map();
      this.auecPricesMap = new Map();
      slimList.forEach(s => {
        [norm(s.shipmatrix_name), norm(s.name), norm(s.game_name)].filter(Boolean).forEach(k => {
          if (better(s, this.byName.get(k))) this.byName.set(k, s);
        });
        const key = norm(s.shipmatrix_name || s.name);
        if (key) {
          if (s.msrp != null || s.warbond != null) this.pricesMap.set(key, s);
          if (s.auec_min != null) this.auecPricesMap.set(key, s);
        }
      });
      console.log('📋 Índice SC Wiki montado:', this.byName.size, 'chaves,', this.pricesMap.size, 'c/ USD,', this.auecPricesMap.size, 'c/ aUEC');
    }

    /* ---------- matching tolerante (exato -> parcial -> por palavra) ---------- */
    _match(shipName) {
      if (!this.byName) return null;
      const n = norm(shipName);
      if (this.byName.has(n)) return this.byName.get(n);
      for (const [k, v] of this.byName) { if (k.includes(n) || n.includes(k)) return v; }
      const parts = n.split(' ').filter(p => p.length > 2);
      for (const p of parts) { for (const [k, v] of this.byName) { if (k.includes(p)) return v; } }
      return null;
    }

    /* ================= INTERFACE COMPATÍVEL COM O UEX ================= */

    // Carrega o dataset (com cache). O índice da SC Wiki já embute preços, então um fetch resolve tudo.
    async getVehicles() {
      const cached = this.cache.get();
      if (cached) { this._buildIndex(cached); return cached; }
      const slim = await this._fetchAll();
      if (slim && slim.length) { this.cache.set(slim); this._buildIndex(slim); return slim; }
      return [];
    }
    // Preços já vêm juntos no getVehicles — estes existem só p/ compatibilidade de chamada.
    async getPrices() { return this.getVehicles(); }
    async getAUECPrices() { return this.getVehicles(); }

    // specs/mídia/links de uma nave (mesma forma que o UEX devolvia)
    getVehicleByName(shipName) {
      const v = this._match(shipName);
      if (!v) return null;
      return {
        container_sizes: v.container_sizes,
        pad_type: v.pad_type,
        url_photos: v.url_photos,
        url_video: null,        // SC Wiki não fornece vídeo
        url_store: v.url_store,
        url_brochure: null,     // SC Wiki não fornece
        url_hotsite: null,      // SC Wiki não fornece
        cargo_capacity: v.cargo,
        crew: v.crew,
        size: v.size,
        // repassadas para a tabela (colunas Hull HP / Shield HP / QT Fuel / H Fuel)
        hull_hp: v.hull_hp,
        shield_hp: v.shield_hp,
        quantum_fuel: v.quantum_fuel,
        hydrogen_fuel: v.hydrogen_fuel,
        manufacturer: v.manufacturer,
        production_status: v.production_status,
        role: v.role,
        slug: v.slug,
        _full: v
      };
    }

    // preço USD (dólares) — msrp/warbond nativos do pledge store (mais confiáveis que UEX)
    getPriceByName(shipName) {
      const v = this._match(shipName);
      if (!v) return null;
      return {
        msrp: v.msrp,
        warbond: v.warbond,
        currency: 'USD',
        on_sale: 0,
        on_sale_warbond: v.warbond ? 1 : 0
      };
    }

    // menor preço aUEC + terminal
    getAUECPriceByName(shipName) {
      const v = this._match(shipName);
      if (!v || v.auec_min == null) return null;
      return { price: v.auec_min, terminal: v.auec_terminal };
    }

    // todas as localizações de compra aUEC
    getAUECLocationsByName(shipName) {
      const v = this._match(shipName);
      return (v && v.auec_locations) ? v.auec_locations : [];
    }

    /* ================= NOVO: COMPONENTES / LOADOUT (sob demanda) ================= */
    // Busca o loadout detalhado (componentes + hardpoints) de uma nave.
    // Pesado (~500KB), então só é chamado ao expandir a nave e fica em cache de sessão (memória).
    async getComponentsByName(shipName) {
      const v = this._match(shipName);
      if (!v || !v.slug) return null;
      if (this.detailCache[v.slug]) return this.detailCache[v.slug];
      // mapa tipo-do-item -> categoria exibida. Ausente = ignora (mounts/torres e peças estruturais).
      const TYPE_CAT = {
        'Weapon Gun': 'Weapons', 'Gun': 'Weapons', 'Mining Laser': 'Weapons',
        'Missile': 'Missiles', 'Rocket': 'Missiles', 'Bomb': 'Missiles',
        'Shield': 'Shields', 'Power Plant': 'Power Plants', 'Cooler': 'Coolers',
        'Quantum Drive': 'Quantum Drive', 'Radar': 'Radar',
        'Main Thruster': 'Thrusters', 'Manneuver Thruster': 'Thrusters', 'Maneuver Thruster': 'Thrusters',
        'Fuel Tank': 'Fuel', 'Fuel Intake': 'Fuel', 'Quantum Fuel Tank': 'Fuel',
        'Weapon Defensive': 'Counter Measures'
      };
      try {
        const resp = await fetch(`${SCWIKI_BASE}/vehicles/${v.slug}?include=ports`);
        if (!resp.ok) { console.warn(`⚠️ SC Wiki componentes HTTP ${resp.status} (${v.slug})`); return null; }
        const d = (await resp.json()).data || {};
        // As armas/mísseis ficam ANINHADOS dentro dos mounts (gimbal/torre/rack), então
        // percorremos os ports recursivamente e categorizamos pelo TIPO do item real.
        const acc = [];
        const walk = (ports) => {
          (ports || []).forEach(p => {
            const it = p && p.equipped_item;
            if (it) {
              const cat = TYPE_CAT[it.type_label || ''];
              if (cat) acc.push({
                category: cat,
                type: it.type_label || '',
                size: (it.size != null) ? it.size : '',
                item: it.name || '',
                manufacturer: (it.manufacturer && it.manufacturer.name) || '',
                grade: (it.grade != null) ? it.grade : ''
              });
            }
            if (Array.isArray(p.ports)) walk(p.ports);          // arma dentro do mount
            if (it && Array.isArray(it.ports)) walk(it.ports);  // slots dentro do item
          });
        };
        walk(Array.isArray(d.ports) ? d.ports : []);
        const result = { hardpoints: acc, version: d.version || (v.version || null) };
        this.detailCache[v.slug] = result;
        return result;
      } catch (e) {
        console.error('❌ Erro ao buscar componentes SC Wiki:', e);
        return null;
      }
    }

    /* ================= HELPERS DE FORMATAÇÃO (iguais aos do UEX, p/ não quebrar o display) ================= */
    formatContainerSizes(containerSizes) {
      if (!containerSizes || containerSizes === '') return '-';
      const sizes = containerSizes.split(',').map(s => s.trim());
      const names = { '1': '1 SCU', '2': '2 SCU', '4': '4 SCU', '8': '8 SCU', '16': '16 SCU', '32': '32 SCU', '64': '64 SCU' };
      return sizes.map(s => names[s] || `${s} SCU`).join(', ');
    }
    formatPadType(padType) {
      if (!padType || padType === '') return '-';
      const padSizes = {
        'XXS': 'Tiny [ XXS ]<br>12 × 16 × 6 m',
        'XS': 'Extra Small [ XS ]<br>24 × 32 × 12 m',
        'S': 'Small [ S ]<br>48 × 48 × 16 m',
        'M': 'Medium [ M ]<br>56 × 88 × 18 m',
        'L': 'Large [ L ]<br>72 × 128 × 36 m',
        'XL': 'Extra Large [ XL ]<br>160 × 272 × 64 m'
      };
      return padSizes[padType.toString().trim().toUpperCase()] || padType;
    }
    formatAUECPrice(auecPrice) {
      if (!auecPrice || auecPrice === 0) return '-';
      return auecPrice.toLocaleString('en-US');
    }

    clearCache() {
      this.cache.clear();
      this.byName = null;
      this.pricesMap = null;
      this.auecPricesMap = null;
      this.detailCache = {};
      console.log('Cache SC Wiki limpo (veículos + detalhes).');
    }
  }

  // Exporta globalmente
  window.SCWikiVehiclesAPI = SCWikiVehiclesAPI;
  console.log('✅ SC Wiki Vehicles API loaded');

})();
