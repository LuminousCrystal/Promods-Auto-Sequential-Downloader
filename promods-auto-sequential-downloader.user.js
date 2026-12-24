// ==UserScript==
// @name         ProMods Auto Sequential Downloader
// @namespace    https://github.com/LuminousCrystal
// @homepageURL  https://github.com/LuminousCrystal/Promods-Sequential-Downloader
// @supportURL   https://github.com/LuminousCrystal/Promods-Sequential-Downloader/issues
// @version      0.1.0
// @description  An unofficial userscript that downloads multipart ProMods files one by one, automatically.
// @license      MIT
// @match        https://promods.net/*
// @match        https://www.promods.net/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_openInTab
// @noframes
// ==/UserScript==

(() => {
    'use strict';

    const JOB_KEY = 'promodsSequentialJobV2';
    const COOLDOWN_KEY = 'promodsDownloadCooldownUntil';
    const INTERVAL_MS = 5 * 60 * 1000 + 20 * 1000;
    const DOWNLOAD_TAB_LIFETIME_MS = 30 * 1000;
    const THEME_KEY = 'promodsSequentialThemeV2';
    const SOLID_KEY = 'promodsSequentialSolid';
    const REPORT_KEY = 'promodsDownloadReport';
    const REPORT_TIMEOUT_MS = 90 * 1000;
    const MAX_COOLDOWN_RETRIES = 3;
    const OWNER_STALE_MS = 15 * 1000;
    const JOB_EXPIRY_MS = 30 * 60 * 1000;
    // A new ID per page instance, so duplicated tabs
    // do not run the same queue at once.
    const INSTANCE_ID = crypto.randomUUID?.() || `${Date.now()}-${Math.random()}`;

    const PACKAGES = [
        { id: 'tgs', label: 'The Great Steppe', pattern: /promods-tgs-v/i },
        { id: 'maghreb', label: 'Maghreb', pattern: /promods-ma-v/i },
        { id: 'europe', label: 'Europe', pattern: /promods-(?:eu-)?v/i }
    ];

    const TEXT = {
        genericTitle: 'ProMods Auto Sequential Downloader',
        packageTitle: '{package} Sequential Downloader',
        close: 'Close',
        fromPart: 'From part',
        toPart: 'To part',
        cancel: 'Cancel Queue',
        start: 'Start',
        launcher: 'Download Queue',
        counterRemaining: 'Time until the next download',
        counterReady: 'Download available',
        setupRequired: 'Open a multipart download list page to configure a queue.',
        singleFile: 'Only one file was detected; no download queue is needed.',
        detected: '{package} · {count} files detected · Ready',
        allSent: 'All selected download requests were sent.',
        waiting: '{package} · {part} waiting · {time}',
        preparing: '{package} · Preparing {part}…',
        rangeComplete: '{package} {start}–{end} requests complete',
        failed: '{part} failed: {error}',
        multipartRequired: 'Run this on a download list containing at least two multipart files.',
        invalidRange: 'Enter a valid start and end number.',
        missingLinks: 'Missing links: {parts}',
        canceled: 'Download queue canceled.',
        checking: '{package} · Checking the response for {part}…',
        notServed: 'ProMods did not serve part {part}. Check the download tab, then start again from {part}.',
        expired: 'An old queue was discarded. To continue, start again from part {part}.'
    };

    let timerId = null;
    // Message kept on screen while no queue is running.
    let notice = null;
    let downloadTab = null;

    function setNotice(key, replacements, state) {
        notice = { key, replacements, state };
        renderStatus();
    }

    function discardExpiredJob() {
        const job = readJob();
        if (!job?.running || Date.now() - (job.heartbeatAt || 0) <= JOB_EXPIRY_MS) return;
        const next = job.files?.[job.index];
        clearJob();
        if (next) setNotice('expired', { part: formatPart(next.part) }, 'error');
    }

    function t(key, replacements = {}) {
        let value = TEXT[key] || key;
        for (const [name, replacement] of Object.entries(replacements)) {
            value = value.replaceAll(`{${name}}`, String(replacement));
        }
        return value;
    }

    function readJob() {
        return GM_getValue(JOB_KEY, null);
    }

    function writeJob(job) {
        GM_setValue(JOB_KEY, job);
    }

    function clearJob() {
        GM_deleteValue(JOB_KEY);
    }

    function readCooldownUntil() {
        return Number(GM_getValue(COOLDOWN_KEY, 0)) || 0;
    }

    function parsePartNumber(text) {
        const match = String(text || '').match(/\.7z\.(\d{3})(?:\b|$)/i);
        return match ? Number(match[1]) : null;
    }

    function findPackageDefinition(text) {
        return PACKAGES.find(item => item.pattern.test(String(text || ''))) || null;
    }

    function findFileRow(link) {
        let element = link.parentElement;
        while (element && element !== document.body) {
            const filenames = element.querySelectorAll('.pm-file-name');
            if (filenames.length === 1) return element;
            if (filenames.length > 1) break;
            element = element.parentElement;
        }
        return null;
    }

    function detectCurrentPackage() {
        const files = new Map();
        const links = document.querySelectorAll('a.pm-dl-btn.free[href*="getdl.php"]');
        let packageDefinition = null;

        for (const link of links) {
            const href = link.href;
            const row = findFileRow(link);
            const displayedFilename = row?.querySelector('.pm-file-name')?.textContent?.trim() || '';
            const rowText = row?.textContent || '';
            let urlFilename = '';

            try {
                urlFilename = new URL(href, location.href).searchParams.get('dlfile') || '';
            } catch (_) {
                // Fall back to the filename shown on the page.
            }

            packageDefinition ||= findPackageDefinition(displayedFilename || urlFilename || rowText);
            const part = parsePartNumber(displayedFilename)
                ?? parsePartNumber(urlFilename)
                ?? parsePartNumber(rowText);

            if (part !== null) {
                files.set(part, {
                    part,
                    href,
                    filename: displayedFilename || urlFilename || `part-${part}`
                });
            }
        }

        if (!files.size) return null;

        const sortedFiles = new Map([...files.entries()].sort((a, b) => a[0] - b[0]));
        return {
            id: packageDefinition?.id || 'unknown',
            label: packageDefinition?.label || 'ProMods Package',
            files: sortedFiles
        };
    }

    function formatPart(part) {
        return String(part).padStart(3, '0');
    }

    function formatRemaining(milliseconds) {
        const seconds = Math.max(0, Math.ceil(milliseconds / 1000));
        const minutesPart = Math.floor(seconds / 60);
        const secondsPart = seconds % 60;
        return `${String(minutesPart).padStart(2, '0')}:${String(secondsPart).padStart(2, '0')}`;
    }

    function renderDockCounter() {
        const counter = document.querySelector('#pmq-counter');
        if (!counter) return;

        const remaining = readCooldownUntil() - Date.now();
        counter.hidden = remaining <= 0;
        counter.textContent = formatRemaining(remaining);
        document.querySelector('#pmq-launcher').title = remaining > 0 ? t('counterRemaining') : t('counterReady');
    }

    function openDownload(file) {
        downloadTab = GM_openInTab(file.href, { active: false, insert: true, setParent: true });
    }

    function closeDownloadTab(delay) {
        const tab = downloadTab;
        downloadTab = null;
        window.setTimeout(() => {
            try {
                tab?.close();
            } catch (_) {
                // Already closed.
            }
        }, delay);
    }

    // Prefer the link on the current page, in case the saved one has expired.
    function freshFile(file) {
        const current = detectCurrentPackage()?.files.get(file.part);
        return current?.filename === file.filename ? current : file;
    }

    function fileKey(href) {
        return new URL(href, location.href).searchParams.get('dlfile') || '';
    }

    function failPart(job) {
        const part = formatPart(job.files[job.index].part);
        downloadTab = null; // left open so the user can see what went wrong
        finishJob('notServed', { part }, 'error');
    }

    function handlePending(job) {
        const report = GM_getValue(REPORT_KEY, null);
        const answered = report && report.filename === job.pending.filename && report.at >= job.pending.at;

        if (!answered) {
            if (Date.now() - job.pending.at > REPORT_TIMEOUT_MS) return failPart(job);
            return scheduleTick(1000);
        }

        if (report.type === 'served') {
            closeDownloadTab(DOWNLOAD_TAB_LIFETIME_MS);
            const next = { ...job, pending: null, retries: 0, index: job.index + 1,
                nextAt: readCooldownUntil(), heartbeatAt: Date.now() };
            if (next.index >= next.files.length) {
                return finishJob('rangeComplete', { package: next.packageLabel,
                    start: formatPart(next.start), end: formatPart(next.end) });
            }
            writeJob(next);
        } else if (report.type === 'cooldown' && (job.retries || 0) < MAX_COOLDOWN_RETRIES) {
            closeDownloadTab(0);
            writeJob({ ...job, pending: null, retries: (job.retries || 0) + 1,
                nextAt: readCooldownUntil(), heartbeatAt: Date.now() });
        } else {
            return failPart(job);
        }
        renderStatus();
        scheduleTick(1000);
    }

    function updateFormForCurrentPage() {
        const detected = detectCurrentPackage();
        const startInput = document.querySelector('#pmq-from');
        const endInput = document.querySelector('#pmq-to');
        const job = readJob();

        updateDialogTitle(detected, job);
        if (job?.running) {
            startInput.value = job.start;
            endInput.value = job.end;
            return;
        }

        if (!detected) return;

        const parts = [...detected.files.keys()];
        const minimum = parts[0];
        const maximum = parts.at(-1);
        startInput.min = minimum;
        startInput.max = maximum;
        startInput.value = minimum;
        endInput.min = minimum;
        endInput.max = maximum;
        endInput.value = maximum;
    }

    function updateDialogTitle(detected = detectCurrentPackage(), job = readJob()) {
        const title = document.querySelector('#pmq-title');
        if (!title) return;

        const packageLabel = job?.running ? job.packageLabel : detected?.label;
        title.textContent = packageLabel
            ? t('packageTitle', { package: packageLabel })
            : t('genericTitle');
    }

    function renderStatus() {
        const status = document.querySelector('#pmq-status');
        const cancelButton = document.querySelector('#pmq-cancel');
        const startButton = document.querySelector('#pmq-start');
        if (!status || !cancelButton || !startButton) return;

        const job = readJob();
        if (!job?.running) {
            const detected = detectCurrentPackage();
            cancelButton.hidden = true;
            startButton.disabled = !detected || detected.files.size < 2;

            if (notice) {
                status.textContent = t(notice.key, notice.replacements);
                status.dataset.state = notice.state;
                return;
            }

            if (!detected) {
                status.textContent = t('setupRequired');
            } else if (detected.files.size < 2) {
                status.textContent = t('singleFile');
            } else {
                status.textContent = t('detected', {
                    package: detected.label,
                    count: detected.files.size
                });
            }
            status.dataset.state = 'idle';
            return;
        }

        cancelButton.hidden = false;
        startButton.disabled = true;

        const nextFile = job.files?.[job.index];
        if (!nextFile) {
            status.textContent = t('allSent');
            status.dataset.state = 'done';
            return;
        }

        if (job.pending) {
            status.textContent = t('checking', { package: job.packageLabel, part: formatPart(nextFile.part) });
            status.dataset.state = 'running';
            return;
        }

        const remaining = Math.max(job.nextAt || 0, readCooldownUntil()) - Date.now();
        if (remaining > 0) {
            status.textContent = t('waiting', {
                package: job.packageLabel,
                part: formatPart(nextFile.part),
                time: formatRemaining(remaining)
            });
            status.dataset.state = 'waiting';
        } else {
            status.textContent = t('preparing', {
                package: job.packageLabel,
                part: formatPart(nextFile.part)
            });
            status.dataset.state = 'running';
        }
    }

    function finishJob(key, replacements, state = 'done') {
        clearJob();
        setNotice(key, replacements, state);
    }

    function scheduleTick(delay = 0) {
        if (timerId !== null) window.clearTimeout(timerId);
        timerId = window.setTimeout(tick, Math.max(0, delay));
    }

    function claimOrRefreshOwnership(job) {
        const now = Date.now();
        if (job.ownerId === INSTANCE_ID) {
            if (now - (job.heartbeatAt || 0) >= 5000) {
                job = { ...job, heartbeatAt: now };
                writeJob(job);
            }
            return job;
        }

        const ownerIsStale = now - (job.heartbeatAt || 0) > OWNER_STALE_MS;
        if (ownerIsStale && !document.hidden) {
            job = { ...job, ownerId: INSTANCE_ID, heartbeatAt: now };
            writeJob(job);
            // Act on a later tick, so a competing tab's claim can arrive first.
        }

        return null;
    }

    function tick() {
        timerId = null;
        renderStatus();
        renderDockCounter();

        let job = readJob();
        if (!job?.running) return;

        job = claimOrRefreshOwnership(job);
        if (!job) {
            scheduleTick(1000);
            return;
        }

        const file = job.files?.[job.index];
        if (!file) {
            finishJob('rangeComplete', {
                package: job.packageLabel,
                start: formatPart(job.start),
                end: formatPart(job.end)
            });
            return;
        }

        if (job.pending) {
            handlePending(job);
            return;
        }

        const nextAllowedAt = Math.max(job.nextAt || 0, readCooldownUntil());
        const remaining = nextAllowedAt - Date.now();
        if (remaining > 0) {
            scheduleTick(Math.min(remaining, 1000));
            return;
        }

        try {
            const target = freshFile(file);
            const pending = { filename: fileKey(target.href), at: Date.now() };
            writeJob({ ...job, pending, heartbeatAt: Date.now() });
            openDownload(target);
            scheduleTick(1000);
        } catch (error) {
            finishJob('failed', { part: formatPart(file.part), error: error?.message || error }, 'error');
        }
    }

    function startQueue() {
        const detected = detectCurrentPackage();
        const startInput = document.querySelector('#pmq-from');
        const endInput = document.querySelector('#pmq-to');
        const status = document.querySelector('#pmq-status');
        const start = Number(startInput?.value);
        const end = Number(endInput?.value);

        if (!detected || detected.files.size < 2) {
            setNotice('multipartRequired', {}, 'error');
            return;
        }

        if (!Number.isInteger(start) || !Number.isInteger(end) || start > end) {
            setNotice('invalidRange', {}, 'error');
            return;
        }

        const selectedFiles = [];
        const missing = [];
        for (let part = start; part <= end; part += 1) {
            const file = detected.files.get(part);
            if (file) selectedFiles.push(file);
            else missing.push(formatPart(part));
        }

        if (missing.length) {
            setNotice('missingLinks', { parts: missing.join(', ') }, 'error');
            return;
        }

        notice = null;
        writeJob({
            running: true,
            packageId: detected.id,
            packageLabel: detected.label,
            start,
            end,
            files: selectedFiles,
            index: 0,
            nextAt: Math.max(Date.now(), readCooldownUntil()),
            createdAt: Date.now(),
            ownerId: INSTANCE_ID,
            heartbeatAt: Date.now()
        });

        renderStatus();
        scheduleTick(0);
    }

    function cancelQueue() {
        clearJob();
        if (timerId !== null) window.clearTimeout(timerId);
        timerId = null;
        updateFormForCurrentPage();
        setNotice('canceled', {}, 'idle');
    }

    // Copy the look of ProMods' own download button and file rows.
    function applySiteTheme() {
        const theme = GM_getValue(THEME_KEY, {});
        const button = document.querySelector('a.pm-dl-btn.free');

        if (button) {
            const css = getComputedStyle(button);
            const solid = color => color && color !== 'transparent' && color !== 'rgba(0, 0, 0, 0)';
            const set = (name, value) => { if (value && value !== 'none') theme[name] = value; };

            if (solid(css.backgroundColor) || css.backgroundImage.includes('gradient')) {
                theme.accent = css.backgroundImage !== 'none'
                    ? css.backgroundImage
                    : `linear-gradient(${css.backgroundColor}, ${css.backgroundColor})`;
                set('button-text', css.color);
                if (solid(css.backgroundColor)) theme.focus = css.backgroundColor;
            }
            set('radius', css.borderRadius);
            set('font', css.fontFamily);
            theme.case = css.textTransform;

            for (let el = button.parentElement; el; el = el.parentElement) {
                const style = getComputedStyle(el);
                // Skip tinted, see-through layers: the dialog needs an opaque color.
                const channels = style.backgroundColor.match(/[\d.]+/g) || [];
                const opaque = style.backgroundColor.startsWith('rgb') && (channels.length === 3 || Number(channels[3]) >= 0.98);
                if (opaque) {
                    theme.panel = style.backgroundColor;
                    set('text', style.color);
                    break;
                }
            }
            GM_setValue(THEME_KEY, theme);
        }

        for (const root of document.querySelectorAll('#pmq-overlay, #pmq-launcher')) {
            for (const [name, value] of Object.entries(theme)) {
                root.style.setProperty(`--pmq-${name}`, value);
            }
        }
    }

    function applyColorScheme() {
        const solid = GM_getValue(SOLID_KEY, false);
        for (const root of document.querySelectorAll('#pmq-overlay, #pmq-launcher')) {
            root.classList.toggle('pmq-solid', solid);
        }
        const toggle = document.querySelector('#pmq-solid-toggle');
        if (toggle) toggle.checked = solid;
    }

    function injectStyles() {
        const style = document.createElement('style');
        style.textContent = `
            #pmq-overlay, #pmq-launcher { font-family: var(--pmq-font, inherit); box-sizing: border-box; }
            #pmq-overlay {
                position: fixed; inset: 0; z-index: 2147483646;
                display: grid; place-items: center; background: rgba(0, 0, 0, .7);
            }
            #pmq-overlay[hidden], #pmq-counter[hidden] { display: none; }
            #pmq-dialog {
                color-scheme: dark;
                width: min(420px, calc(100vw - 32px)); overflow: hidden;
                color: var(--pmq-text, #eee); background: var(--pmq-panel, #161616);
                border: 1px solid rgba(128, 128, 128, .3); border-radius: var(--pmq-radius, 4px);
            }
            #pmq-head {
                display: flex; align-items: center; justify-content: space-between;
                padding: 12px 18px; border-bottom: 2px solid var(--pmq-focus, #e8590c);
            }
            #pmq-title { margin: 0; color: inherit; font: 700 16px/1.4 var(--pmq-font, inherit); }
            #pmq-close { color: inherit; background: none; border: 0; font-size: 22px; cursor: pointer; }
            #pmq-body { padding: 18px; }
            .pmq-label { display: block; margin: 0 0 6px; font-size: 13px; opacity: .75; }
            #pmq-range { display: grid; grid-template-columns: 1fr 24px 1fr; align-items: end; gap: 8px; }
            #pmq-range-separator { height: 38px; display: grid; place-items: center; opacity: .5; }
            .pmq-number {
                box-sizing: border-box; width: 100%; height: 38px; padding: 0 10px;
                color: inherit; background: rgba(128, 128, 128, .12);
                border: 1px solid rgba(128, 128, 128, .35); border-radius: var(--pmq-radius, 4px);
            }
            #pmq-status { min-height: 20px; margin: 14px 0; font-size: 13px; line-height: 1.5; }
            #pmq-status[data-state="error"] { color: #ff7373; }
            #pmq-status[data-state="done"] { color: #72d995; }
            #pmq-actions { display: flex; justify-content: flex-end; gap: 8px; }
            .pmq-button, #pmq-launcher {
                height: 38px; padding: 0 18px; border: 0; cursor: pointer;
                border-radius: var(--pmq-radius, 4px); font-weight: 700; font-size: 13px;
                text-transform: var(--pmq-case, none);
            }
            #pmq-start, #pmq-launcher {
                color: var(--pmq-button-text, #fff);
                /* The site's tint sits on a solid base, so nothing shows through. */
                background: var(--pmq-accent, linear-gradient(#e8590c, #e8590c)), var(--pmq-panel, #161616);
            }
            #pmq-start:disabled { opacity: .45; cursor: not-allowed; }
            #pmq-cancel { color: inherit; background: rgba(128, 128, 128, .2); }
            .pmq-button:hover:enabled, #pmq-launcher:hover { filter: brightness(1.12); }
            #pmq-launcher {
                position: fixed; right: 20px; bottom: 20px; z-index: 2147483645;
                display: flex; align-items: center; gap: 10px;
                box-shadow: 0 4px 16px rgba(0, 0, 0, .4);
            }
            #pmq-counter {
                padding: 2px 6px; border-radius: 3px; background: rgba(0, 0, 0, .3);
                font-variant-numeric: tabular-nums;
            }
            #pmq-toggle-row {
                display: flex; align-items: center; gap: 8px;
                margin-top: 14px; font-size: 13px; cursor: pointer;
            }
            #pmq-solid-toggle { margin: 0; accent-color: #e8590c; }
            /* Solid orange scheme, like "Continue to install guide". */
            #pmq-overlay.pmq-solid #pmq-start, #pmq-launcher.pmq-solid {
                color: #fff; background: #e8590c;
                text-transform: uppercase; letter-spacing: .5px;
            }
            #pmq-overlay.pmq-solid #pmq-head { border-bottom-color: #e8590c; }
        `;
        document.head.appendChild(style);
    }

    function injectUI() {
        const overlay = document.createElement('div');
        overlay.id = 'pmq-overlay';
        overlay.hidden = true;
        overlay.innerHTML = `
            <section id="pmq-dialog" role="dialog" aria-modal="true" aria-labelledby="pmq-title">
                <header id="pmq-head">
                    <h2 id="pmq-title">ProMods Auto Sequential Downloader</h2>
                    <button id="pmq-close" type="button" aria-label="Close">×</button>
                </header>
                <div id="pmq-body">
                    <div id="pmq-range">
                        <div>
                            <label id="pmq-from-label" class="pmq-label" for="pmq-from">From part</label>
                            <input id="pmq-from" class="pmq-number" type="number" min="1" value="1" inputmode="numeric">
                        </div>
                        <div id="pmq-range-separator">→</div>
                        <div>
                            <label id="pmq-to-label" class="pmq-label" for="pmq-to">To part</label>
                            <input id="pmq-to" class="pmq-number" type="number" min="1" value="1" inputmode="numeric">
                        </div>
                    </div>

                    <label id="pmq-toggle-row">
                        <input id="pmq-solid-toggle" type="checkbox">
                        Solid orange buttons
                    </label>

                    <p id="pmq-status" data-state="idle"></p>

                    <div id="pmq-actions">
                        <button id="pmq-cancel" class="pmq-button" type="button" hidden>Cancel Queue</button>
                        <button id="pmq-start" class="pmq-button" type="button">Start</button>
                    </div>
                </div>
            </section>
        `;

        const launcher = document.createElement('button');
        launcher.id = 'pmq-launcher';
        launcher.type = 'button';
        launcher.innerHTML = '<span>Download Queue</span><span id="pmq-counter" hidden></span>';

        document.body.append(overlay, launcher);
        applySiteTheme();
        applyColorScheme();
        document.querySelector('#pmq-solid-toggle').addEventListener('change', event => {
            GM_setValue(SOLID_KEY, event.target.checked);
            applyColorScheme();
        });

        document.querySelector('#pmq-close').addEventListener('click', () => {
            overlay.hidden = true;
        });
        document.querySelector('#pmq-launcher').addEventListener('click', () => {
            updateFormForCurrentPage();
            applyColorScheme();
            renderStatus();
            overlay.hidden = false;
            document.querySelector('#pmq-from')?.focus();
        });
        document.querySelector('#pmq-start').addEventListener('click', startQueue);
        document.querySelector('#pmq-cancel').addEventListener('click', cancelQueue);
        document.querySelector('#pmq-dialog').addEventListener('keydown', event => {
            if (event.key === 'Enter' && event.target.matches('.pmq-number') && !readJob()?.running) {
                event.preventDefault();
                startQueue();
            }
            if (event.key === 'Escape') overlay.hidden = true;
        });

        updateFormForCurrentPage();
        renderStatus();
        renderDockCounter();
    }

    // Runs on getdl.php: tell the queue what the site actually returned.
    function reportDownloadPage() {
        const filename = fileKey(location.href);
        const deadline = Date.now() + 10 * 1000;

        const check = () => {
            let type = null;
            let seconds = 0;
            const countdown = document.getElementById('countdown')?.textContent.trim() || '';
            const wait = document.body.textContent.match(/wait\s+(\d+)\s+seconds/i);

            if (document.getElementById('progressBar')) {
                type = 'served';
            } else if (Number(countdown) > 0 || wait) {
                type = 'cooldown';
                seconds = Number(countdown) || Number(wait[1]);
            } else if (Date.now() < deadline) {
                window.setTimeout(check, 500);
                return;
            } else {
                type = 'unknown';
            }

            const at = Date.now();
            if (type === 'served') GM_setValue(COOLDOWN_KEY, at + INTERVAL_MS);
            if (type === 'cooldown') GM_setValue(COOLDOWN_KEY, at + (seconds + 10) * 1000);
            GM_setValue(REPORT_KEY, { filename, type, at });
        };
        check();
    }

    function init() {
        if (location.pathname.endsWith('/getdl.php')) {
            reportDownloadPage();
            return;
        }


        injectStyles();
        injectUI();
        discardExpiredJob();

        if (readJob()?.running) scheduleTick(0);
        window.setInterval(() => {
            // Lets tabs opened before the queue started take over if its owner closes.
            if (readJob()?.running && timerId === null) scheduleTick(0);
            renderDockCounter();
            const overlay = document.querySelector('#pmq-overlay');
            if (overlay && !overlay.hidden) renderStatus();
        }, 1000);

        document.addEventListener('visibilitychange', () => {
            if (!document.hidden && readJob()?.running) scheduleTick(0);
        });

    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init, { once: true });
    } else {
        init();
    }
})();
