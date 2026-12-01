// Live park weather for the static demo (LocalGuide #223).
//
// The Django site fetches the National Weather Service forecast on the
// server. This snapshot has no server, so the guest's browser calls
// api.weather.gov directly (it allows cross-origin requests and needs no
// key), and keeps the forecast in localStorage for 30 minutes. If NWS
// can't be reached, the weather chip stays hidden: never made-up weather.
(() => {
    const chip = document.querySelector('[data-weather]');
    const dialog = document.getElementById('weather-dialog');
    if (!chip || !dialog || !window.fetch) return;

    const { lat, lon, tz } = chip.dataset;
    const point = `${Number(lat).toFixed(4)},${Number(lon).toFixed(4)}`;
    const FRESH_MS = 30 * 60 * 1000;
    const STALE_MS = 3 * 60 * 60 * 1000;
    const POINTS_MS = 7 * 24 * 60 * 60 * 1000;
    const TIMEOUT_MS = 5000;
    const HOURLY_COUNT = 12;
    const DAILY_COUNT = 7;

    // NWS icon codes (https://api.weather.gov/icons) to Material Symbols
    const DEFAULT_ICON = 'thermostat';
    const GROUPS = {
        clear: ['skc', 'few', 'wind_skc', 'wind_few', 'hot'],
        partly: ['sct', 'wind_sct'],
        cloud: ['bkn', 'ovc', 'wind_bkn', 'wind_ovc'],
        rainy: ['rain', 'rain_showers', 'rain_showers_hi'],
        thunderstorm: ['tsra', 'tsra_sct', 'tsra_hi'],
        weather_snowy: ['snow', 'blizzard', 'rain_snow', 'snow_sleet'],
        weather_mix: ['sleet', 'rain_sleet', 'fzra', 'rain_fzra', 'snow_fzra'],
        foggy: ['fog', 'haze', 'smoke', 'dust'],
        tornado: ['tornado'],
        cyclone: ['hurricane', 'tropical_storm'],
        ac_unit: ['cold'],
    };
    const ICON_BY_CODE = {};
    Object.entries(GROUPS).forEach(([group, codes]) => codes.forEach((code) => { ICON_BY_CODE[code] = group; }));
    const DAY_NIGHT = { clear: ['sunny', 'clear_night'], partly: ['partly_cloudy_day', 'partly_cloudy_night'] };

    function iconFor(url, isDay) {
        const match = /\/icons\/land\/[^/]+\/([^/?,]+)/.exec(url || '');
        const group = match && ICON_BY_CODE[match[1]];
        if (!group) return DEFAULT_ICON;
        return DAY_NIGHT[group] ? DAY_NIGHT[group][isDay ? 0 : 1] : group;
    }

    // ---------- Storage (it can be unavailable, e.g. in a private window) ----------

    function read(key) {
        try { return JSON.parse(localStorage.getItem(key)); } catch (error) { return null; }
    }

    function write(key, value) {
        try { localStorage.setItem(key, JSON.stringify(value)); } catch (error) { /* not saved: fine */ }
    }

    // ---------- Fetching ----------

    async function getJSON(url) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
        try {
            const response = await fetch(url, { headers: { Accept: 'application/geo+json' }, signal: controller.signal });
            if (!response.ok) throw new Error(`NWS ${response.status}`);
            return await response.json();
        } finally {
            clearTimeout(timer);
        }
    }

    function isNwsUrl(url) {
        try { return new URL(url).origin === 'https://api.weather.gov'; } catch (error) { return false; }
    }

    async function forecastUrls() {
        const key = `tpg-weather-points:${point}`;
        const cached = read(key);
        if (cached && Date.now() - cached.savedAt < POINTS_MS) return cached;
        const data = await getJSON(`https://api.weather.gov/points/${point}`);
        const urls = { hourly: data.properties.forecastHourly, daily: data.properties.forecast, savedAt: Date.now() };
        if (!isNwsUrl(urls.hourly) || !isNwsUrl(urls.daily)) throw new Error('Unexpected forecast URL');
        write(key, urls);
        return urls;
    }

    function period(raw) {
        const rain = raw.probabilityOfPrecipitation && raw.probabilityOfPrecipitation.value;
        return {
            start: raw.startTime,
            end: raw.endTime,
            isDay: Boolean(raw.isDaytime),
            temp: Math.round(raw.temperature),
            summary: raw.shortForecast || '',
            icon: iconFor(raw.icon, raw.isDaytime),
            rain: rain == null ? null : Math.round(rain),
        };
    }

    async function fetchForecast() {
        const urls = await forecastUrls();
        const [hourly, daily] = await Promise.all([getJSON(urls.hourly), getJSON(urls.daily)]);
        return {
            fetchedAt: Date.now(),
            hourly: hourly.properties.periods.slice(0, 24).map(period),
            daily: daily.properties.periods.map(period),
        };
    }

    async function loadForecast() {
        const key = `tpg-weather:${point}`;
        const cached = read(key);
        const age = cached ? Date.now() - cached.fetchedAt : Infinity;
        if (age < FRESH_MS) return cached;
        try {
            const fresh = await fetchForecast();
            write(key, fresh);
            return fresh;
        } catch (error) {
            return age < STALE_MS ? cached : null; // the last good forecast, for a while
        }
    }

    // ---------- The park's own clock ----------

    const hourFormat = new Intl.DateTimeFormat('en-US', { hour: 'numeric', timeZone: tz });
    const timeFormat = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: tz });
    const dayFormat = new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: tz });
    const dateKey = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: tz });

    function buildWeather(forecast, now) {
        const hourly = forecast.hourly.filter((p) => new Date(p.end) > now);
        if (!hourly.length) return null;
        const today = dateKey.format(now);

        // Pair the 7-day forecast's day and night periods into one row per date
        const days = new Map();
        forecast.daily.forEach((p) => {
            if (new Date(p.end) <= now) return;
            const start = new Date(p.start);
            const key = dateKey.format(start);
            if (!days.has(key)) {
                days.set(key, {
                    key, label: key === today ? 'Today' : dayFormat.format(start),
                    icon: p.icon, summary: p.summary, high: null, low: null, rain: null,
                });
            }
            const day = days.get(key);
            if (p.isDay) {
                day.high = p.temp;
                day.icon = p.icon;
                day.summary = p.summary;
            } else {
                day.low = p.temp;
            }
            if (p.rain != null) day.rain = Math.max(day.rain || 0, p.rain);
        });
        const daily = [...days.values()].sort((a, b) => a.key.localeCompare(b.key)).slice(0, DAILY_COUNT);
        const todayRow = daily[0] && daily[0].key === today ? daily[0] : null;

        return {
            now: hourly[0],
            high: todayRow ? todayRow.high : null,
            low: todayRow ? todayRow.low : null,
            rain: todayRow ? todayRow.rain : hourly[0].rain,
            hourly: hourly.slice(0, HOURLY_COUNT + 1).map((p, index) => ({
                ...p, label: index === 0 ? 'Now' : hourFormat.format(new Date(p.start)),
            })),
            daily,
            updated: timeFormat.format(new Date(forecast.fetchedAt)),
        };
    }

    // ---------- Rendering ----------

    function esc(text) {
        return String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }

    function icon(name, classes) {
        return `<span class="material-symbols-outlined ${classes}" aria-hidden="true">${esc(name)}</span>`;
    }

    function rainBadge(rain, keepSpace) {
        if (!rain && !keepSpace) return '';
        return `<span class="flex items-center text-[11px] font-semibold text-tertiary ${rain ? '' : 'invisible'}">`
            + `${icon('water_drop', 'text-[12px]')}${rain || 0}%<span class="sr-only"> chance of rain</span></span>`;
    }

    function render(weather) {
        const { now } = weather;
        const temperature = `${now.temp}°F`;

        chip.querySelector('[data-weather-icon]').textContent = now.icon;
        chip.querySelector('[data-weather-temp]').textContent = temperature;
        chip.querySelector('button').setAttribute('aria-label', `Weather: ${now.summary}, ${temperature}. Show the forecast`);

        const todayParts = [];
        if (weather.high != null) todayParts.push(`High ${weather.high}°`);
        if (weather.low != null) todayParts.push(`Low ${weather.low}°`);
        if (weather.rain) todayParts.push(`Rain ${weather.rain}%`);
        dialog.querySelector('[data-weather-now]').innerHTML = `
            ${icon(now.icon, 'text-[56px] text-tertiary-fixed')}
            <div class="min-w-0">
                <p class="font-headline text-4xl leading-none font-semibold">${now.temp}°<span class="sr-only">F</span></p>
                <p class="mt-1 text-sm font-semibold">${esc(now.summary)}</p>
                <p class="mt-0.5 text-xs text-surface-container-high/90">${esc(todayParts.join(' · '))}</p>
            </div>`;

        dialog.querySelector('[data-weather-hourly]').innerHTML = weather.hourly.map((hour) => `
            <li class="relative flex w-16 shrink-0 snap-start flex-col items-center gap-1 rounded-2xl border border-outline-variant/30 bg-surface-container px-1 py-2.5 text-center">
                <span class="text-[11px] font-bold text-on-surface-variant">${esc(hour.label)}</span>
                ${icon(hour.icon, 'text-[24px] text-primary')}
                <span class="sr-only">${esc(hour.summary)},</span>
                <span class="text-sm font-bold">${hour.temp}°</span>
                ${rainBadge(hour.rain, true)}
            </li>`).join('');

        dialog.querySelector('[data-weather-daily]').innerHTML = weather.daily.map((day) => `
            <li class="flex items-center gap-3 px-3 py-2.5">
                <span class="w-12 shrink-0 text-sm font-bold">${esc(day.label)}</span>
                ${icon(day.icon, 'shrink-0 text-[22px] text-primary')}
                <span class="min-w-0 flex-1 truncate text-xs text-on-surface-variant">${esc(day.summary)}</span>
                ${day.rain ? `<span class="shrink-0">${rainBadge(day.rain, false)}</span>` : ''}
                <span class="w-20 shrink-0 text-right text-sm">
                    ${day.low != null ? `<span class="text-on-surface-variant"><span class="sr-only">Low </span>${day.low}°</span>` : ''}
                    ${day.high != null ? `<span class="ml-1 font-bold"><span class="sr-only">High </span>${day.high}°</span>` : ''}
                </span>
            </li>`).join('');

        dialog.querySelector('[data-weather-updated]').textContent = `Updated ${weather.updated} · Forecast: National Weather Service`;
        chip.hidden = false;
    }

    // ---------- The sheet: ✕, Esc, a tap outside or the back gesture close it ----------

    chip.querySelector('button').addEventListener('click', () => {
        if (dialog.open) return;
        dialog.showModal();
        history.pushState({ dialog: dialog.id }, '');
    });
    dialog.querySelectorAll('[data-dialog-close]').forEach((button) => {
        button.addEventListener('click', () => dialog.close());
    });
    dialog.addEventListener('click', (event) => {
        if (event.target === dialog) dialog.close();
    });
    window.addEventListener('popstate', () => {
        if (dialog.open) dialog.close();
    });
    dialog.addEventListener('close', () => {
        if (history.state && history.state.dialog === dialog.id) history.back();
    });

    loadForecast()
        .then((forecast) => {
            const weather = forecast && buildWeather(forecast, new Date());
            if (weather) render(weather);
        })
        .catch(() => { /* an odd response: leave the chip hidden */ });
})();
