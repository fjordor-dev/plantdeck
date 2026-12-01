"use strict";

const {
  Plugin,
  ItemView,
  PluginSettingTab,
  Setting,
  Notice,
  TFile,
  TFolder,
  requestUrl,
  normalizePath,
} = require("obsidian");

const VIEW_TYPE_PLANTDECK = "plantdeck-view";
const SECRET_KEY_ID = "plantdeck-floracodex-key";
const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
const COMPRESSED_MAX_BYTES = 50 * 1024;

const LIGHT_LEVELS = [
  "Direct sun",
  "Bright indirect",
  "Medium light",
  "Low light",
];

const SAFETY_OPTIONS = [
  { value: "", label: "Unknown" },
  { value: "safe", label: "\u{1F43E} Pet & child safe" },
  { value: "toxic_pets", label: "\u26A0\uFE0F Toxic to pets" },
  { value: "toxic_all", label: "\u26A0\uFE0F Toxic to pets & kids" },
];

const QUICK_LOG_PRESETS = [
  { key: "note", icon: "\u{1F4DD}", label: "Note" },
  { key: "pruned", icon: "\u2702\uFE0F", label: "Pruned" },
  { key: "misted", icon: "\u{1F4A8}", label: "Misted" },
  { key: "pest", icon: "\u{1F41B}", label: "Pest care" },
  { key: "cleaned", icon: "\u{1F9FC}", label: "Cleaned leaves" },
  { key: "propagated", icon: "\u{1F331}", label: "Propagated" },
];

const WEEKDAYS_MON = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

const DEFAULT_SETTINGS = {
  plantsFolder: "Plants",
  imagesFolder: "Plants/Images",
  metadataSchema: "en",
  roomsList: "Living Room, Kitchen, Bedroom, Bathroom, Office, Hallway",
  defaultWaterInterval: 7,
  defaultFertilizeInterval: 30,
  snoozeDays: 2,
  winterWaterSlowdown: true,
  winterWaterMultiplier: 1.5,
  pauseFertilizeWinter: true,
  mirrorDailyNote: false,
  dailyNoteFolder: "",
  dailyNoteHeading: "## \u{1FAB4} Plant Care",
  onlineSearchEnabled: true,
  defaultSearchProvider: "inaturalist",
  downloadImagesLocally: true,
  floraCodexBaseUrl: "https://api.floracodex.com",
  floraCodexApiKey: "",
};

function getTodayDate() {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

function formatIsoDate(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function todayIso() {
  return formatIsoDate(getTodayDate());
}

function parseIsoDate(isoStr) {
  if (!isoStr) return null;
  const match = String(isoStr).trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return null;
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
}

function addDays(d, n) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
}

function diffDaysBetween(a, b) {
  return Math.round((a.getTime() - b.getTime()) / 86400000);
}

function isWinterDate(d) {
  const m = d.getMonth() + 1;
  return m === 11 || m === 12 || m === 1 || m === 2;
}

function isWinterMonth() {
  return isWinterDate(getTodayDate());
}

function diffDaysFromToday(isoStr) {
  const then = parseIsoDate(isoStr);
  if (!then) return null;
  return diffDaysBetween(getTodayDate(), then);
}

function getEffectiveWaterInterval(plant, settings, refDate = getTodayDate()) {
  const base = Math.max(1, Number(plant.waterInterval) || 7);
  if (settings.winterWaterSlowdown && isWinterDate(refDate)) {
    const mult = Math.max(1, Number(settings.winterWaterMultiplier) || 1.5);
    return Math.max(base, Math.round(base * mult));
  }
  return base;
}

function sanitizeFileName(name) {
  return String(name || "Untitled Plant")
    .replace(/[\\/:*?"<>|]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80) || "Untitled Plant";
}

function detectImageExtension(buffer) {
  if (!buffer || buffer.byteLength < 12) return null;
  const b = new Uint8Array(buffer);
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg";
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "png";
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return "gif";
  if (
    b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
    b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50
  ) {
    return "webp";
  }
  return null;
}

async function deckCompressImageBuffer(arrayBuffer, maxBytes = COMPRESSED_MAX_BYTES, maxDim = 600) {
  try {
    const blob = new Blob([arrayBuffer]);
    const imgUrl = URL.createObjectURL(blob);
    try {
      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = reject;
        el.src = imgUrl;
      });
      const w = img.naturalWidth || img.width || 0;
      const h = img.naturalHeight || img.height || 0;
      if (!w || !h) return { buffer: arrayBuffer, ext: "jpg" };

      const scale = Math.min(1, maxDim / Math.max(w, h));
      let tw = Math.max(1, Math.round(w * scale));
      let th = Math.max(1, Math.round(h * scale));

      const renderBlob = async (cw, ch, q) => {
        const canvas = document.createElement("canvas");
        canvas.width = cw;
        canvas.height = ch;
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, cw, ch);
        ctx.drawImage(img, 0, 0, cw, ch);
        return await new Promise((res) => canvas.toBlob(res, "image/jpeg", q));
      };

      let quality = 0.82;
      let outBlob = await renderBlob(tw, th, quality);
      while (outBlob && outBlob.size > maxBytes && quality > 0.26) {
        quality = Math.max(0.25, Number((quality - 0.08).toFixed(2)));
        outBlob = await renderBlob(tw, th, quality);
      }
      while (outBlob && outBlob.size > maxBytes && Math.max(tw, th) > 200) {
        tw = Math.max(1, Math.round(tw * 0.85));
        th = Math.max(1, Math.round(th * 0.85));
        outBlob = await renderBlob(tw, th, quality);
      }
      if (!outBlob) return { buffer: arrayBuffer, ext: "jpg" };
      return { buffer: await outBlob.arrayBuffer(), ext: "jpg" };
    } finally {
      URL.revokeObjectURL(imgUrl);
    }
  } catch (e) {
    return { buffer: arrayBuffer, ext: "jpg" };
  }
}

async function ensureFolder(app, folderPath) {
  const clean = normalizePath(folderPath || "");
  if (!clean) return;
  const parts = clean.split("/").filter(Boolean);
  let cur = "";
  for (const part of parts) {
    cur = cur ? `${cur}/${part}` : part;
    if (!app.vault.getAbstractFileByPath(cur)) {
      try {
        await app.vault.createFolder(cur);
      } catch (e) {
        // Ignore race condition if folder already exists
      }
    }
  }
}

function getMarkdownFilesInFolder(app, folderPath) {
  const clean = normalizePath(folderPath || "");
  if (!clean) return [];
  const root = app.vault.getAbstractFileByPath(clean);
  if (!(root instanceof TFolder)) return [];
  const files = [];
  const walk = (folder) => {
    for (const child of folder.children) {
      if (child instanceof TFolder) {
        walk(child);
      } else if (child instanceof TFile && child.extension === "md") {
        files.push(child);
      }
    }
  };
  walk(root);
  return files;
}

function insertUnderHeading(content, headingCandidates, defaultHeading, lineToInsert) {
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (headingCandidates.some((h) => trimmed.toLowerCase() === h.toLowerCase())) {
      lines.splice(i + 1, 0, lineToInsert);
      return lines.join("\n");
    }
  }
  const base = content.replace(/\s+$/, "");
  return `${base}\n\n${defaultHeading}\n${lineToInsert}\n`;
}

function appendUnderSectionEnd(content, heading, lineToInsert) {
  const cleanHeading = String(heading || "").trim();
  if (!cleanHeading) {
    const base = content.replace(/\s+$/, "");
    return base ? `${base}\n${lineToInsert}\n` : `${lineToInsert}\n`;
  }
  const lines = content.split(/\r?\n/);
  const headingIdx = lines.findIndex((l) => l.trim().toLowerCase() === cleanHeading.toLowerCase());
  if (headingIdx === -1) {
    const base = content.replace(/\s+$/, "");
    return base ? `${base}\n\n${cleanHeading}\n${lineToInsert}\n` : `${cleanHeading}\n${lineToInsert}\n`;
  }
  const level = (cleanHeading.match(/^#+/)?.[0].length) || 2;
  let insertIdx = lines.length;
  for (let i = headingIdx + 1; i < lines.length; i++) {
    const m = lines[i].match(/^(#{1,6})\s/);
    if (m && m[1].length <= level) {
      insertIdx = i;
      break;
    }
  }
  while (insertIdx > headingIdx + 1 && lines[insertIdx - 1].trim() === "") {
    insertIdx -= 1;
  }
  lines.splice(insertIdx, 0, lineToInsert);
  return lines.join("\n");
}

function extractPhotoDate(app, linkVal, settings) {
  const raw = String(linkVal || "");
  const m = raw.match(/(\d{4}-\d{2}-\d{2})/);
  if (m) return m[1];
  const file = resolveVaultImageFile(app, raw, settings);
  if (file instanceof TFile && file.stat?.ctime) {
    return formatIsoDate(new Date(file.stat.ctime));
  }
  return "";
}

function normalizeSafety(fm) {
  const raw = String(fm.safety ?? fm.sakerhet ?? "").trim().toLowerCase();
  if (raw === "safe" || raw === "pet_safe" || raw === "non-toxic") return "safe";
  if (raw === "toxic_all" || raw === "toxic_kids" || raw === "toxic_pets_kids") return "toxic_all";
  if (raw === "toxic_pets" || raw === "toxic") return "toxic_pets";
  if (typeof fm.pet_safe === "boolean") {
    return fm.pet_safe ? "safe" : "toxic_pets";
  }
  return "";
}

function parsePhotosArray(fm, coverImage) {
  const raw = fm.photos ?? fm.foton;
  const list = [];
  const pushClean = (val) => {
    const s = String(val || "").trim();
    if (s && !list.includes(s)) list.push(s);
  };
  if (Array.isArray(raw)) {
    for (const item of raw) pushClean(item);
  } else if (typeof raw === "string" && raw.trim()) {
    pushClean(raw);
  }
  if (coverImage && !list.includes(coverImage)) {
    list.unshift(coverImage);
  }
  return list;
}

function parsePlantFromFile(app, file, settings) {
  const fm = app.metadataCache.getFileCache(file)?.frontmatter || {};
  const rawType = String(fm.type ?? fm.typ ?? "").toLowerCase();
  const isExplicitOther = rawType && rawType !== "plant" && rawType !== "planta";
  if (isExplicitOther) return null;

  const env = String(fm.environment ?? fm.miljo ?? "indoor").toLowerCase();
  const name = String(fm.name ?? fm.namn ?? file.basename).trim() || file.basename;
  const species = String(fm.species ?? fm.art ?? "").trim();
  const room = String(fm.room ?? fm.rum ?? "Unassigned").trim() || "Unassigned";
  const light = String(fm.light ?? fm.ljus ?? "Bright indirect").trim() || "Bright indirect";
  const waterInterval = Math.max(1, Number(fm.water_interval_days ?? fm.vattningsintervall ?? settings.defaultWaterInterval) || 7);
  const lastWatered = fm.last_watered ?? fm.senast_vattnad ? String(fm.last_watered ?? fm.senast_vattnad).slice(0, 10) : "";
  const snoozeUntil = fm.water_snooze_until ?? fm.vattning_snooze_till ? String(fm.water_snooze_until ?? fm.vattning_snooze_till).slice(0, 10) : "";
  const fertInterval = Math.max(0, Number(fm.fertilize_interval_days ?? fm.godslingsintervall ?? settings.defaultFertilizeInterval) || 0);
  const lastFertilized = fm.last_fertilized ?? fm.senast_godslad ? String(fm.last_fertilized ?? fm.senast_godslad).slice(0, 10) : "";
  const lastRepotted = fm.last_repotted ?? fm.senast_omplanterad ? String(fm.last_repotted ?? fm.senast_omplanterad).slice(0, 10) : "";
  const potSizeCm = Number(fm.pot_size_cm ?? fm.kruka_cm ?? 0) || 0;
  const needsRepot = Boolean(fm.needs_repot ?? fm.behover_storre_kruka ?? false);
  const safety = normalizeSafety(fm);
  const image = String(fm.image ?? fm.bild ?? "").trim();
  const photos = parsePhotosArray(fm, image);

  const plant = {
    file,
    path: file.path,
    mtime: file.stat?.mtime || 0,
    environment: env,
    name,
    species,
    room,
    light,
    waterInterval,
    lastWatered,
    snoozeUntil,
    fertInterval,
    lastFertilized,
    lastRepotted,
    potSizeCm,
    needsRepot,
    safety,
    image,
    photos,
  };
  return computePlantStatus(plant, settings);
}

function computePlantStatus(plant, settings) {
  const today = getTodayDate();
  const effectiveInterval = getEffectiveWaterInterval(plant, settings, today);
  const lwDate = parseIsoDate(plant.lastWatered);
  const snoozeDate = parseIsoDate(plant.snoozeUntil);

  let daysSinceWater = lwDate ? diffDaysBetween(today, lwDate) : null;
  let baseNextDate = lwDate ? addDays(lwDate, effectiveInterval) : today;
  let isSnoozed = false;

  if (snoozeDate && snoozeDate > baseNextDate && snoozeDate > today) {
    baseNextDate = snoozeDate;
    isSnoozed = true;
  }

  let daysUntilWater = -999;
  let waterState = "needs_water";
  let waterLabel = "Never watered";

  if (isSnoozed) {
    daysUntilWater = diffDaysBetween(baseNextDate, today);
    waterState = "snoozed";
    waterLabel = `\u{1F4A4} +${daysUntilWater}d`;
  } else if (lwDate) {
    daysUntilWater = diffDaysBetween(baseNextDate, today);
    if (daysUntilWater < 0) {
      waterState = "needs_water";
      waterLabel = `Overdue ${Math.abs(daysUntilWater)}d`;
    } else if (daysUntilWater === 0) {
      waterState = "needs_water";
      waterLabel = "Water today";
    } else if (daysUntilWater <= 2) {
      waterState = "water_soon";
      waterLabel = `Water in ${daysUntilWater}d`;
    } else {
      waterState = "ok";
      waterLabel = `Water in ${daysUntilWater}d`;
    }
  } else if (snoozeDate && snoozeDate >= today) {
    daysUntilWater = diffDaysBetween(snoozeDate, today);
    if (daysUntilWater === 0) {
      waterState = "needs_water";
      waterLabel = "Water today";
    } else {
      isSnoozed = true;
      waterState = "snoozed";
      waterLabel = `\u{1F4A4} +${daysUntilWater}d`;
    }
  }

  const winterPaused = Boolean(settings.pauseFertilizeWinter && isWinterMonth());
  let fertilizeDue = false;
  let fertLabel = "Not scheduled";

  if (plant.fertInterval > 0) {
    if (winterPaused) {
      fertLabel = "Paused (winter)";
    } else {
      const daysSinceFert = diffDaysFromToday(plant.lastFertilized);
      if (daysSinceFert === null) {
        fertilizeDue = true;
        fertLabel = "Fertilizing due";
      } else {
        const untilFert = plant.fertInterval - daysSinceFert;
        if (untilFert <= 0) {
          fertilizeDue = true;
          fertLabel = untilFert === 0 ? "Fertilize today" : `Fertilize overdue ${Math.abs(untilFert)}d`;
        } else {
          fertLabel = `Fertilize in ${untilFert}d`;
        }
      }
    }
  }

  plant.effectiveWaterInterval = effectiveInterval;
  plant.winterPaceActive = Boolean(settings.winterWaterSlowdown && isWinterMonth() && effectiveInterval !== plant.waterInterval);
  plant.isSnoozed = isSnoozed;
  plant.daysSinceWater = daysSinceWater;
  plant.daysUntilWater = daysUntilWater;
  plant.waterState = waterState;
  plant.waterLabel = waterLabel;
  plant.fertilizeDue = fertilizeDue;
  plant.fertLabel = fertLabel;
  return plant;
}

function buildMonthCalendarEvents(plants, year, month, settings) {
  const map = new Map();
  const monthStart = new Date(year, month, 1);
  const monthEnd = new Date(year, month + 1, 0);
  const today = getTodayDate();
  const todayStr = formatIsoDate(today);
  const todayInMonth = today >= monthStart && today <= monthEnd;

  const pushEvent = (iso, ev) => {
    if (!map.has(iso)) map.set(iso, []);
    map.get(iso).push(ev);
  };

  const inMonth = (d) => d && d >= monthStart && d <= monthEnd;

  for (const plant of plants) {
    // 1. Completed care markers
    const lwDate = parseIsoDate(plant.lastWatered);
    if (inMonth(lwDate)) {
      pushEvent(formatIsoDate(lwDate), { kind: "water_done", plant, label: "Watered" });
    }

    const lfDate = parseIsoDate(plant.lastFertilized);
    if (inMonth(lfDate)) {
      pushEvent(formatIsoDate(lfDate), { kind: "fert_done", plant, label: "Fertilized" });
    }

    const lrDate = parseIsoDate(plant.lastRepotted);
    if (inMonth(lrDate)) {
      pushEvent(formatIsoDate(lrDate), { kind: "repot_done", plant, label: "Repotted" });
    }

    // 2. Scheduled & projected watering (respecting snooze + winter pace)
    const snoozeDate = parseIsoDate(plant.snoozeUntil);
    const todayInt = getEffectiveWaterInterval(plant, settings, today);
    let wCursor = null;

    if (!lwDate) {
      if (snoozeDate && snoozeDate > today) {
        wCursor = snoozeDate;
      } else {
        if (todayInMonth) {
          pushEvent(todayStr, { kind: "water_overdue", plant, label: "Never watered" });
        }
        wCursor = addDays(today, todayInt);
      }
    } else {
      let nextDue = addDays(lwDate, getEffectiveWaterInterval(plant, settings, lwDate));
      if (snoozeDate && snoozeDate > nextDue) {
        nextDue = snoozeDate;
      }
      if (nextDue < today) {
        if (todayInMonth) {
          const overdueDays = diffDaysBetween(today, nextDue);
          pushEvent(todayStr, { kind: "water_overdue", plant, label: `Overdue ${overdueDays}d` });
        }
        wCursor = addDays(today, todayInt);
      } else {
        wCursor = nextDue;
      }
    }

    let guard = 0;
    while (wCursor && wCursor <= monthEnd && guard < 400) {
      guard += 1;
      if (wCursor >= monthStart) {
        const iso = formatIsoDate(wCursor);
        const isToday = iso === todayStr;
        const isSnoozeDay = snoozeDate && iso === formatIsoDate(snoozeDate) && wCursor > today;
        pushEvent(iso, {
          kind: isToday ? "water_today" : "water_due",
          plant,
          label: isSnoozeDay ? "Snoozed watering" : (isToday ? "Water today" : "Scheduled watering"),
        });
      }
      const step = getEffectiveWaterInterval(plant, settings, wCursor);
      wCursor = addDays(wCursor, step);
    }

    // 3. Scheduled & projected fertilizing
    const fInt = Number(plant.fertInterval) || 0;
    if (fInt > 0) {
      let fCursor = null;
      if (!lfDate) {
        if (todayInMonth && !(settings.pauseFertilizeWinter && isWinterDate(today))) {
          pushEvent(todayStr, { kind: "fert_due", plant, label: "Fertilizing due" });
        }
        fCursor = addDays(today, fInt);
      } else {
        const nextFert = addDays(lfDate, fInt);
        if (nextFert < today) {
          if (todayInMonth && !(settings.pauseFertilizeWinter && isWinterDate(today))) {
            const ov = diffDaysBetween(today, nextFert);
            pushEvent(todayStr, { kind: "fert_due", plant, label: `Fertilize overdue ${ov}d` });
          }
          fCursor = addDays(today, fInt);
        } else {
          fCursor = nextFert;
        }
      }

      if (fCursor && fCursor <= monthEnd) {
        if (fCursor < monthStart) {
          const gap = diffDaysBetween(monthStart, fCursor);
          fCursor = addDays(fCursor, Math.ceil(gap / fInt) * fInt);
        }
        while (fCursor <= monthEnd) {
          if (!(settings.pauseFertilizeWinter && isWinterDate(fCursor))) {
            const iso = formatIsoDate(fCursor);
            pushEvent(iso, {
              kind: "fert_due",
              plant,
              label: iso === todayStr ? "Fertilize today" : "Scheduled fertilizing",
            });
          }
          fCursor = addDays(fCursor, fInt);
        }
      }
    }
  }

  return map;
}

function resolveVaultImageFile(app, imageVal, settings) {
  if (!imageVal) return null;
  const raw = String(imageVal).trim();
  if (/^https?:\/\//i.test(raw)) return null;
  const clean = raw.replace(/^!?\[\[/, "").replace(/\]\]$/, "").replace(/^["']|["']$/g, "").split("|")[0].trim();
  if (!clean) return null;

  let file = app.metadataCache.getFirstLinkpathDest(clean, "");
  if (!file) {
    const direct = app.vault.getAbstractFileByPath(normalizePath(clean));
    if (direct instanceof TFile) file = direct;
  }
  if (!file && settings.imagesFolder) {
    const inImg = app.vault.getAbstractFileByPath(normalizePath(`${settings.imagesFolder}/${clean}`));
    if (inImg instanceof TFile) file = inImg;
  }
  return file instanceof TFile ? file : null;
}

function resolveImageSrc(app, imageVal, settings) {
  if (!imageVal) return null;
  const raw = String(imageVal).trim();
  if (/^https?:\/\//i.test(raw)) {
    return settings.onlineSearchEnabled ? raw : null;
  }
  const file = resolveVaultImageFile(app, raw, settings);
  return file ? app.vault.getResourcePath(file) : null;
}

async function saveImageBytesToVault(app, imagesFolder, baseName, arrayBuffer) {
  if (!arrayBuffer || arrayBuffer.byteLength === 0) {
    throw new Error("Empty image file.");
  }
  if (arrayBuffer.byteLength > MAX_IMAGE_BYTES) {
    throw new Error("Image exceeds 3 MiB limit.");
  }
  const ext = detectImageExtension(arrayBuffer);
  if (!ext) {
    throw new Error("Unsupported image format (use JPG, PNG, WebP, or GIF).");
  }
  await ensureFolder(app, imagesFolder);
  const comp = await deckCompressImageBuffer(arrayBuffer, COMPRESSED_MAX_BYTES, 600);
  const safeBase = sanitizeFileName(baseName).toLowerCase().replace(/\s+/g, "-");
  let candidate = `${safeBase}.${comp.ext}`;
  let fullPath = normalizePath(`${imagesFolder}/${candidate}`);
  let n = 1;
  while (app.vault.getAbstractFileByPath(fullPath)) {
    candidate = `${safeBase}-${n}.${comp.ext}`;
    fullPath = normalizePath(`${imagesFolder}/${candidate}`);
    n += 1;
  }
  await app.vault.createBinary(fullPath, comp.buffer);
  return `[[${candidate}]]`;
}

async function mirrorCareToDailyNote(app, settings, entryLine) {
  if (!settings.mirrorDailyNote) return;
  const dateStr = todayIso();
  const [yyyy, mm] = dateStr.split("-");
  let folder = String(settings.dailyNoteFolder || "").trim();

  if (!folder) {
    const coreDaily = app.internalPlugins?.getPluginById?.("daily-notes");
    const coreFolder = coreDaily?.instance?.options?.folder;
    if (coreFolder) folder = String(coreFolder).trim();
  }

  let file = null;
  if (folder) {
    const cleanFolder = normalizePath(folder);
    const directCandidates = [
      normalizePath(`${cleanFolder}/${dateStr}.md`),
      normalizePath(`${cleanFolder}/${yyyy}/${mm}/${dateStr}.md`),
      normalizePath(`${cleanFolder}/${yyyy}/${dateStr}.md`),
    ];
    for (const cand of directCandidates) {
      const f = app.vault.getAbstractFileByPath(cand);
      if (f instanceof TFile) {
        file = f;
        break;
      }
    }
    if (!file) {
      const scoped = getMarkdownFilesInFolder(app, cleanFolder);
      file = scoped.find((f) => f.basename === dateStr || f.basename.startsWith(dateStr)) || null;
    }
    if (!file) {
      await ensureFolder(app, cleanFolder);
      file = await app.vault.create(normalizePath(`${cleanFolder}/${dateStr}.md`), `# ${dateStr}\n`);
    }
  } else {
    const rootCand = app.vault.getAbstractFileByPath(`${dateStr}.md`);
    if (rootCand instanceof TFile) {
      file = rootCand;
    } else {
      file = await app.vault.create(`${dateStr}.md`, `# ${dateStr}\n`);
    }
  }

  const content = await app.vault.read(file);
  const updated = appendUnderSectionEnd(content, settings.dailyNoteHeading || "## \u{1FAB4} Plant Care", entryLine);
  await app.vault.modify(file, updated);
}

class PlantDeckView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.plants = [];
    this.activeTab = "plants";
    this.viewMode = "grid";
    this.statusFilter = "all";
    this.roomFilter = "all";
    this.lightFilter = "all";
    this.safetyFilter = "all";
    this.sortBy = "watering";
    this.searchQuery = "";
    this.selectedPath = null;
    this.addingRoom = false;
    this.filtersCollapsed = false;
    this.filterDrawerEl = null;
    this.filterToggleBtnEl = null;

    // Sidebar interactive state
    this.activePhotoPath = "";
    this.activePhotoPlantPath = "";
    this.quickLogPreset = "note";
    this._sidebarRenderToken = 0;

    // Calendar state
    const now = getTodayDate();
    this.calYear = now.getFullYear();
    this.calMonth = now.getMonth();
    this.calSelectedIso = formatIsoDate(now);
    this.calRoomFilter = "all";
    this.calGridEl = null;
    this.calMonthTitleEl = null;

    // Find state
    this.searchProvider = plugin.settings.defaultSearchProvider || "inaturalist";
    this.findQuery = "";
    this.findResults = [];
    this.findLoading = false;
    this.findError = "";
    this.previewDraft = null;

    this.controlsEl = null;
    this.pillsEl = null;
    this.listAreaEl = null;
    this.sidebarEl = null;
    this._refreshTimer = null;
  }

  getViewType() {
    return VIEW_TYPE_PLANTDECK;
  }

  getDisplayText() {
    return "PlantDeck";
  }

  getIcon() {
    return "leaf";
  }

  async onOpen() {
    this.loadPlants();
    this.renderFull();

    const scheduleRefresh = (file) => {
      if (!file || !file.path) return;
      const folder = normalizePath(this.plugin.settings.plantsFolder || "");
      if (folder && !file.path.startsWith(folder + "/") && file.path !== folder) return;
      if (this._refreshTimer) window.clearTimeout(this._refreshTimer);
      this._refreshTimer = window.setTimeout(() => {
        this._refreshTimer = null;
        this.loadPlants();
        if (this.activeTab === "plants") {
      this.calGridEl = null;
      this.calMonthTitleEl = null;
      this.waterAllBtnEl = null;
      this.renderPlantsControls(main);
      this.listAreaEl = main.createDiv();
      this.sidebarEl = body.createDiv({ cls: "pd-sidebar" });
      this.renderPills();
      this.renderListArea();
      this.refreshWaterAllButton();
      this.renderSidebar();
    } else if (this.activeTab === "calendar") {
          this.renderCalendarGridAndPanel();
        }
      }, 250);
    };

    this.registerEvent(this.app.metadataCache.on("changed", (f) => scheduleRefresh(f)));
    this.registerEvent(this.app.vault.on("create", (f) => scheduleRefresh(f)));
    this.registerEvent(this.app.vault.on("delete", (f) => scheduleRefresh(f)));
    this.registerEvent(this.app.vault.on("rename", (f) => scheduleRefresh(f)));
  }

  async onClose() {
    if (this._refreshTimer) {
      window.clearTimeout(this._refreshTimer);
      this._refreshTimer = null;
    }
  }

  openManualAdd() {
    this.activeTab = "find";
    this.previewDraft = this.createEmptyDraft();
    this.renderFull();
  }

  createEmptyDraft(seed = {}) {
    const rooms = this.getAvailableRooms();
    return {
      name: seed.name || "",
      species: seed.species || "",
      family: seed.family || "",
      room: seed.room || rooms[0] || "Living Room",
      light: seed.light || "Bright indirect",
      safety: seed.safety || "",
      waterInterval: Number(seed.waterInterval) || this.plugin.settings.defaultWaterInterval || 7,
      fertInterval: Number(seed.fertInterval) || this.plugin.settings.defaultFertilizeInterval || 30,
      potSizeCm: Number(seed.potSizeCm) || 14,
      lastWatered: seed.lastWatered || todayIso(),
      imageUrl: seed.imageUrl || "",
      localImageBytes: null,
      localImageName: "",
    };
  }

  getAvailableRooms() {
    const set = new Set();
    String(this.plugin.settings.roomsList || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .forEach((r) => set.add(r));
    for (const p of this.plants) {
      if (p.room && p.room !== "Unassigned") set.add(p.room);
    }
    return Array.from(set);
  }

  loadPlants() {
    const files = getMarkdownFilesInFolder(this.app, this.plugin.settings.plantsFolder);
    const parsed = [];
    for (const file of files) {
      const p = parsePlantFromFile(this.app, file, this.plugin.settings);
      if (p && p.environment !== "outdoor") {
        parsed.push(p);
      }
    }
    this.plants = parsed;
    if (this.selectedPath && !this.plants.some((p) => p.path === this.selectedPath)) {
      this.selectedPath = null;
    }
  }

  getFilteredPlants() {
    const q = this.searchQuery.trim().toLowerCase();
    const list = this.plants.filter((p) => {
      if (this.statusFilter === "needs_water" && p.waterState !== "needs_water") return false;
      if (this.statusFilter === "water_soon" && p.waterState !== "water_soon") return false;
      if (this.statusFilter === "fertilize_due" && !p.fertilizeDue) return false;
      if (this.statusFilter === "needs_repot" && !p.needsRepot) return false;
      if (this.roomFilter !== "all" && p.room !== this.roomFilter) return false;
      if (this.lightFilter !== "all" && p.light !== this.lightFilter) return false;
      if (this.safetyFilter === "safe" && p.safety !== "safe") return false;
      if (this.safetyFilter === "toxic" && p.safety !== "toxic_pets" && p.safety !== "toxic_all") return false;
      if (q) {
        const hay = `${p.name} ${p.species} ${p.room} ${p.light}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    list.sort((a, b) => {
      if (this.sortBy === "watering") {
        if (a.daysUntilWater !== b.daysUntilWater) return a.daysUntilWater - b.daysUntilWater;
        return a.name.localeCompare(b.name);
      }
      if (this.sortBy === "recent") {
        return (b.lastWatered || "").localeCompare(a.lastWatered || "") || b.mtime - a.mtime;
      }
      if (this.sortBy === "room") {
        return a.room.localeCompare(b.room) || a.name.localeCompare(b.name);
      }
      return a.name.localeCompare(b.name);
    });
    return list;
  }

  renderFull() {
    const container = this.containerEl.children[1];
    container.empty();
    const root = container.createDiv({ cls: "pd-root" });

    // Topbar
    const topbar = root.createDiv({ cls: "pd-topbar" });
    const brand = topbar.createDiv({ cls: "pd-brand" });
    brand.createSpan({ text: "\u{1FAB4}" });
    brand.createSpan({ text: "PlantDeck" });

    const tabs = topbar.createDiv({ cls: "pd-tabs" });

    const addTab = (id, label) => {
      const btn = tabs.createEl("button", {
        cls: `pd-tab-btn${this.activeTab === id ? " is-active" : ""}`,
        text: label,
      });
      btn.onclick = () => {
        this.activeTab = id;
        this.renderFull();
      };
    };

    addTab("plants", "My Plants");
    addTab("calendar", "\u{1F4C5} Calendar");
    addTab("find", "Find Plant");

    const body = root.createDiv({
      cls: `pd-body${this.activeTab === "calendar" ? " is-calendar-view" : ""}`,
    });
    const main = body.createDiv({ cls: "pd-main" });

    if (this.activeTab === "plants") {
      this.calGridEl = null;
      this.calMonthTitleEl = null;
      this.waterAllBtnEl = null;
      this.renderPlantsControls(main);
      this.pillsEl = main.createDiv({ cls: "pd-pills" });
      this.listAreaEl = main.createDiv();
      this.sidebarEl = body.createDiv({ cls: "pd-sidebar" });
      this.renderPills();
      this.renderListArea();
      this.refreshWaterAllButton();
      this.renderSidebar();
    } else if (this.activeTab === "calendar") {
      this.pillsEl = null;
      this.listAreaEl = null;
      this.waterAllBtnEl = null;
      this.sidebarEl = body.createDiv({ cls: "pd-sidebar is-calendar-panel" });
      this.renderCalendarTab(main);
    } else {
      this.pillsEl = null;
      this.listAreaEl = null;
      this.sidebarEl = null;
      this.calGridEl = null;
      this.calMonthTitleEl = null;
      this.waterAllBtnEl = null;
      this.renderFindTab(main);
    }
  }

  /* ==================== MY PLANTS TAB ==================== */

  getActiveFilterCount() {
    let n = 0;
    if (this.searchQuery.trim()) n += 1;
    if (this.statusFilter !== "all") n += 1;
    if (this.roomFilter !== "all") n += 1;
    if (this.lightFilter !== "all") n += 1;
    if (this.safetyFilter !== "all") n += 1;
    return n;
  }

  refreshFilterToggleButton() {
    if (!this.filterToggleBtnEl) return;
    const activeCount = this.getActiveFilterCount();
    const arrow = this.filtersCollapsed ? "\u25BC" : "\u25B2";
    const countTxt = activeCount > 0 ? ` (${activeCount})` : "";
    this.filterToggleBtnEl.setText(`Filters ${arrow}${countTxt}`);
    this.filterToggleBtnEl.classList.toggle("is-active", activeCount > 0 && this.filtersCollapsed);
  }

  renderPlantsControls(main) {
    // Always-visible compact action bar
    const topBar = main.createDiv({ cls: "pd-controls-row" });

    this.filterToggleBtnEl = topBar.createEl("button", {
      cls: "pd-btn pd-filter-toggle-btn",
      text: "Filters \u25B2",
    });
    this.filterToggleBtnEl.onclick = () => {
      this.filtersCollapsed = !this.filtersCollapsed;
      if (this.filterDrawerEl) {
        this.filterDrawerEl.classList.toggle("is-collapsed", this.filtersCollapsed);
      }
      this.refreshFilterToggleButton();
    };

    const viewBtn = topBar.createEl("button", {
      cls: "pd-btn",
      text: this.viewMode === "grid" ? "\u2630 List" : "\u229E Grid",
    });
    viewBtn.onclick = () => {
      this.viewMode = this.viewMode === "grid" ? "list" : "grid";
      viewBtn.setText(this.viewMode === "grid" ? "\u2630 List" : "\u229E Grid");
      this.renderListArea();
    };

    const addBtn = topBar.createEl("button", {
      cls: "pd-btn pd-btn-primary",
      text: "+ Add plant",
    });
    addBtn.onclick = () => this.openManualAdd();

    this.waterAllBtnEl = topBar.createEl("button", {
      cls: "pd-btn pd-btn-water-all",
      text: "",
    });
    this.waterAllBtnEl.onclick = async () => {
      const due = this.getFilteredPlants().filter((p) => p.waterState === "needs_water");
      if (due.length === 0) return;
      for (const p of due) {
        await this.logCareAction(p, "water", { silent: true });
      }
      new Notice(`\u{1F4A7} Watered ${due.length} plant${due.length === 1 ? "" : "s"}!`);
      this.renderPills();
      this.renderListArea();
      this.refreshWaterAllButton();
      this.renderSidebar();
    };

    // Collapsible filter drawer (Search, Sort, Dropdowns, Status & Room pills)
    this.filterDrawerEl = main.createDiv({
      cls: `pd-filter-drawer${this.filtersCollapsed ? " is-collapsed" : ""}`,
    });

    const row1 = this.filterDrawerEl.createDiv({ cls: "pd-controls-row" });

    const searchInput = row1.createEl("input", {
      cls: "pd-search-input",
      type: "search",
      placeholder: "Search your plants by name, species, room...",
    });
    searchInput.value = this.searchQuery;
    searchInput.addEventListener("input", (e) => {
      this.searchQuery = e.target.value;
      this.renderListArea();
      this.refreshWaterAllButton();
    });

    const sortSel = row1.createEl("select", { cls: "pd-select" });
    const sortOptions = [
      { v: "watering", l: "Sort: Next watering" },
      { v: "recent", l: "Sort: Recently watered" },
      { v: "room", l: "Sort: Room" },
      { v: "name", l: "Sort: Name A\u2013Z" },
    ];
    for (const opt of sortOptions) {
      const o = sortSel.createEl("option", { value: opt.v, text: opt.l });
      if (opt.v === this.sortBy) o.selected = true;
    }
    sortSel.addEventListener("change", (e) => {
      this.sortBy = e.target.value;
      this.renderListArea();
    });

    const row2 = this.filterDrawerEl.createDiv({ cls: "pd-controls-row" });

    const lightSel = row2.createEl("select", { cls: "pd-select" });
    lightSel.createEl("option", { value: "all", text: "All light levels" });
    for (const l of LIGHT_LEVELS) {
      const o = lightSel.createEl("option", { value: l, text: l });
      if (l === this.lightFilter) o.selected = true;
    }
    lightSel.addEventListener("change", (e) => {
      this.lightFilter = e.target.value;
      this.renderListArea();
      this.refreshWaterAllButton();
    });

    const safeSel = row2.createEl("select", { cls: "pd-select" });
    const safeOpts = [
      { v: "all", l: "All safety" },
      { v: "safe", l: "\u{1F43E} Pet & child safe" },
      { v: "toxic", l: "\u26A0\uFE0F Toxic" },
    ];
    for (const so of safeOpts) {
      const o = safeSel.createEl("option", { value: so.v, text: so.l });
      if (so.v === this.safetyFilter) o.selected = true;
    }
    safeSel.addEventListener("change", (e) => {
      this.safetyFilter = e.target.value;
      this.renderListArea();
      this.refreshWaterAllButton();
    });

    this.pillsEl = this.filterDrawerEl.createDiv({ cls: "pd-pills" });
    this.refreshFilterToggleButton();
  }

  refreshWaterAllButton() {
    this.refreshFilterToggleButton();
    if (!this.waterAllBtnEl) return;
    const due = this.getFilteredPlants().filter((p) => p.waterState === "needs_water");
    if (due.length === 0) {
      this.waterAllBtnEl.style.display = "none";
      return;
    }
    this.waterAllBtnEl.style.display = "inline-flex";
    const scopeLabel = this.roomFilter !== "all" ? `Water ${this.roomFilter}` : "Water all due";
    this.waterAllBtnEl.setText(`\u{1F4A7} ${scopeLabel} (${due.length})`);
  }

  renderPills() {
    if (!this.pillsEl) return;
    this.pillsEl.empty();

    const total = this.plants.length;
    const needsWater = this.plants.filter((p) => p.waterState === "needs_water").length;
    const waterSoon = this.plants.filter((p) => p.waterState === "water_soon").length;
    const fertDue = this.plants.filter((p) => p.fertilizeDue).length;
    const repot = this.plants.filter((p) => p.needsRepot).length;

    const defs = [
      { key: "all", label: `All plants (${total})`, danger: false },
      { key: "needs_water", label: `\u{1F4A7} Needs water ${needsWater}`, danger: needsWater > 0 },
      { key: "water_soon", label: `\u23F3 Soon ${waterSoon}`, danger: false },
      { key: "fertilize_due", label: `\u{1F9EA} Fertilize ${fertDue}`, danger: false },
      { key: "needs_repot", label: `\u{1FAB4} Repot ${repot}`, danger: false },
    ];

    for (const d of defs) {
      const isActive = d.key === "all"
        ? (this.statusFilter === "all" && this.roomFilter === "all")
        : (this.statusFilter === d.key);
      const cls = `pd-pill${isActive ? " is-active" : ""}${d.danger ? " is-danger" : ""}`;
      const btn = this.pillsEl.createEl("button", { cls, text: d.label });
      btn.onclick = () => {
        if (d.key === "all") {
          this.statusFilter = "all";
          this.roomFilter = "all";
        } else {
          this.statusFilter = this.statusFilter === d.key ? "all" : d.key;
          this.roomFilter = "all";
        }
        this.renderPills();
        this.renderListArea();
        this.refreshWaterAllButton();
      };
    }

    const rooms = this.getAvailableRooms();
    for (const r of rooms) {
      const count = this.plants.filter((p) => p.room === r).length;
      const isActive = this.roomFilter === r;
      const label = count > 0 ? `${r} (${count})` : r;
      const btn = this.pillsEl.createEl("button", {
        cls: `pd-pill${isActive ? " is-active" : ""}`,
        text: label,
      });
      btn.onclick = () => {
        this.roomFilter = this.roomFilter === r ? "all" : r;
        this.statusFilter = "all";
        this.renderPills();
        this.renderListArea();
        this.refreshWaterAllButton();
      };
    }

    const addRoomBtn = this.pillsEl.createEl("button", {
      cls: `pd-pill pd-pill-add${this.addingRoom ? " is-active" : ""}`,
      text: "+ Room",
    });
    addRoomBtn.onclick = () => {
      this.addingRoom = !this.addingRoom;
      this.renderPills();
    };

    if (this.addingRoom) {
      const addRow = this.pillsEl.createDiv({ cls: "pd-add-room-row" });
      const inp = addRow.createEl("input", {
        cls: "pd-add-room-input",
        type: "text",
        placeholder: "New room name (e.g. Balcony, Study)...",
      });

      const commitRoom = async () => {
        const clean = inp.value.replace(/,/g, " ").replace(/\s+/g, " ").trim();
        if (!clean) {
          this.addingRoom = false;
          this.renderPills();
          return;
        }
        const existing = String(this.plugin.settings.roomsList || "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        if (!existing.some((x) => x.toLowerCase() === clean.toLowerCase())) {
          existing.push(clean);
          this.plugin.settings.roomsList = existing.join(", ");
          await this.plugin.saveSettings();
          new Notice(`Added room: ${clean}`);
        }
        this.addingRoom = false;
        this.renderPills();
        this.renderSidebar();
      };

      const saveBtn = addRow.createEl("button", { cls: "pd-btn pd-btn-primary pd-btn-sm", text: "Add" });
      saveBtn.onclick = () => commitRoom();

      const cancelBtn = addRow.createEl("button", { cls: "pd-btn pd-btn-sm", text: "Cancel" });
      cancelBtn.onclick = () => {
        this.addingRoom = false;
        this.renderPills();
      };

      inp.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          commitRoom();
        } else if (e.key === "Escape") {
          this.addingRoom = false;
          this.renderPills();
        }
      });

      window.setTimeout(() => inp.focus(), 10);
    }
  }

  renderListArea() {
    if (!this.listAreaEl) return;
    this.listAreaEl.empty();

    const items = this.getFilteredPlants();
    if (items.length === 0) {
      const empty = this.listAreaEl.createDiv({ cls: "pd-empty" });
      empty.createDiv({
        text: this.plants.length === 0
          ? `No plants in "${this.plugin.settings.plantsFolder}" yet.`
          : "No plants match your current filter.",
      });
      const btn = empty.createEl("button", { cls: "pd-btn pd-btn-primary", text: "+ Add your first plant" });
      btn.onclick = () => this.openManualAdd();
      return;
    }

    if (this.viewMode === "list") {
      const listEl = this.listAreaEl.createDiv({ cls: "pd-list" });
      for (const p of items) {
        const row = listEl.createDiv({
          cls: `pd-list-row${this.selectedPath === p.path ? " is-selected" : ""}`,
        });
        row.onclick = () => {
          this.selectedPath = p.path;
          this.renderListArea();
          this.renderSidebar();
        };

        const thumb = row.createDiv({ cls: "pd-list-thumb" });
        const imgSrc = resolveImageSrc(this.app, p.image, this.plugin.settings);
        if (imgSrc) thumb.createEl("img", { attr: { src: imgSrc, alt: p.name } });
        else thumb.createSpan({ text: "\u{1FAB4}" });

        const mainCol = row.createDiv({ cls: "pd-list-main" });
        mainCol.createDiv({ cls: "pd-card-title", text: p.name });
        const safetyTag = p.safety === "safe" ? " \u2022 \u{1F43E} Safe" : (p.safety ? " \u2022 \u26A0\uFE0F Toxic" : "");
        mainCol.createDiv({
          cls: "pd-card-sub",
          text: `${p.room} \u2022 ${p.waterLabel}${p.needsRepot ? " \u2022 Repot" : ""}${safetyTag}`,
        });

        const acts = row.createDiv({ cls: "pd-list-actions" });
        const snoozeBtn = acts.createEl("button", { cls: "pd-btn pd-btn-sm", text: "\u{1F4A4}" });
        snoozeBtn.setAttribute("aria-label", `Snooze +${this.plugin.settings.snoozeDays || 2} days`);
        snoozeBtn.onclick = async (ev) => {
          ev.stopPropagation();
          await this.snoozePlant(p);
        };

        const quickWater = acts.createEl("button", { cls: "pd-btn pd-btn-sm", text: "\u{1F4A7}" });
        quickWater.setAttribute("aria-label", "Water now");
        quickWater.onclick = async (ev) => {
          ev.stopPropagation();
          await this.logCareAction(p, "water");
        };
      }
      return;
    }

    const grid = this.listAreaEl.createDiv({ cls: "pd-grid" });
    for (const p of items) {
      const card = grid.createDiv({
        cls: `pd-card${this.selectedPath === p.path ? " is-selected" : ""}`,
      });
      card.onclick = () => {
        this.selectedPath = p.path;
        this.renderListArea();
        this.renderSidebar();
      };

      const media = card.createDiv({ cls: "pd-card-media" });
      const imgSrc = resolveImageSrc(this.app, p.image, this.plugin.settings);
      if (imgSrc) {
        media.createEl("img", { attr: { src: imgSrc, alt: p.name, loading: "lazy" } });
      } else {
        media.createDiv({ cls: "pd-placeholder", text: "\u{1FAB4}" });
      }

      const badges = media.createDiv({ cls: "pd-badge-row" });
      const badgeCls =
        p.waterState === "needs_water" ? "pd-badge is-overdue" :
        p.waterState === "water_soon" ? "pd-badge is-soon" :
        p.waterState === "snoozed" ? "pd-badge is-snoozed" : "pd-badge is-ok";
      badges.createSpan({ cls: badgeCls, text: p.waterLabel });
      if (p.needsRepot) {
        badges.createSpan({ cls: "pd-badge is-soon", text: "\u{1FAB4} Repot" });
      }

      // Bottom overlay: safety badge (left) + 1-click quick water (right)
      const bottomOv = media.createDiv({ cls: "pd-card-bottom-overlay" });
      const leftSlot = bottomOv.createDiv();
      if (p.safety === "toxic_all") {
        leftSlot.createSpan({ cls: "pd-badge is-toxic", text: "\u26A0\uFE0F Pets/Kids" });
      } else if (p.safety === "toxic_pets") {
        leftSlot.createSpan({ cls: "pd-badge is-toxic", text: "\u26A0\uFE0F Pets" });
      } else if (p.safety === "safe") {
        leftSlot.createSpan({ cls: "pd-badge is-safe", text: "\u{1F43E} Safe" });
      }

      const qwBtn = bottomOv.createEl("button", {
        cls: `pd-quick-water-btn${p.waterState === "needs_water" ? " is-due" : ""}`,
        text: "\u{1F4A7}",
      });
      qwBtn.setAttribute("aria-label", `Water ${p.name}`);
      qwBtn.setAttribute("title", `Water ${p.name} now`);
      qwBtn.onclick = async (ev) => {
        ev.stopPropagation();
        await this.logCareAction(p, "water");
      };

      const info = card.createDiv({ cls: "pd-card-info" });
      info.createDiv({ cls: "pd-card-title", text: p.name });
      info.createDiv({ cls: "pd-card-sub", text: p.species || p.light });
      const meta = info.createDiv({ cls: "pd-card-meta" });
      meta.createSpan({ text: p.room });
      if (p.potSizeCm > 0) meta.createSpan({ text: `\u00D8 ${p.potSizeCm} cm` });
    }
  }

  renderSidebar() {
    if (!this.sidebarEl) return;
    this.sidebarEl.empty();

    const plant = this.plants.find((p) => p.path === this.selectedPath);
    if (!plant) {
      this.sidebarEl.style.display = "none";
      return;
    }
    this.sidebarEl.style.display = "flex";

    if (this.activePhotoPlantPath !== plant.path) {
      this.activePhotoPlantPath = plant.path;
      this.activePhotoPath = plant.image || (plant.photos[0] || "");
    } else if (this.activePhotoPath && !plant.photos.includes(this.activePhotoPath) && this.activePhotoPath !== plant.image) {
      this.activePhotoPath = plant.image || (plant.photos[0] || "");
    }

    const head = this.sidebarEl.createDiv({ cls: "pd-sidebar-head" });
    const closeBtn = head.createEl("button", { cls: "pd-btn", text: "\u2190 Close" });
    closeBtn.onclick = () => {
      this.selectedPath = null;
      this.renderListArea();
      this.renderSidebar();
    };
    const openNoteBtn = head.createEl("button", { cls: "pd-btn", text: "Open note \u2197" });
    openNoteBtn.onclick = () => {
      this.app.workspace.getLeaf(false).openFile(plant.file);
    };

    // Plant title header (always visible at top of detail card)
    const titleBlock = this.sidebarEl.createDiv({ cls: "pd-sidebar-title-block" });
    titleBlock.createEl("h3", { cls: "pd-sidebar-title", text: plant.name });
    const subParts = [];
    if (plant.species && plant.species.toLowerCase() !== plant.name.toLowerCase()) {
      subParts.push(plant.species);
    }
    if (plant.room) subParts.push(plant.room);
    if (plant.potSizeCm > 0) subParts.push(`\u00D8 ${plant.potSizeCm} cm`);
    if (subParts.length > 0) {
      titleBlock.createDiv({ cls: "pd-sidebar-subtitle", text: subParts.join(" \u2022 ") });
    }

    // Hero photo + caption
    const displayLink = this.activePhotoPath || plant.image;
    const hero = this.sidebarEl.createDiv({ cls: "pd-sidebar-hero" });
    const imgSrc = resolveImageSrc(this.app, displayLink, this.plugin.settings);
    if (imgSrc) hero.createEl("img", { attr: { src: imgSrc, alt: plant.name } });
    else hero.createDiv({ cls: "pd-placeholder", text: "\u{1FAB4}" });

    if (displayLink && plant.photos.length > 0) {
      const cap = hero.createDiv({ cls: "pd-hero-caption" });
      const dt = extractPhotoDate(this.app, displayLink, this.plugin.settings);
      if (dt) cap.createSpan({ cls: "pd-badge", text: `\u{1F4F8} ${dt}` });
      else cap.createSpan();

      if (displayLink !== plant.image) {
        const setCoverBtn = cap.createEl("button", {
          cls: "pd-btn pd-btn-sm pd-btn-primary",
          text: "\u2605 Set cover",
        });
        setCoverBtn.onclick = async () => {
          await this.updatePlantFields(plant, { image: displayLink });
          new Notice("Updated cover photo.");
        };
      }
    }

    // Photo timeline strip (if 2+ photos or at least 1 timeline photo)
    if (plant.photos.length > 1) {
      const strip = this.sidebarEl.createDiv({ cls: "pd-timeline-strip" });
      for (const link of plant.photos) {
        const item = strip.createDiv({
          cls: `pd-timeline-item${link === displayLink ? " is-active" : ""}`,
        });
        const thumb = item.createDiv({ cls: "pd-timeline-thumb" });
        const src = resolveImageSrc(this.app, link, this.plugin.settings);
        if (src) thumb.createEl("img", { attr: { src, alt: plant.name } });
        const dt = extractPhotoDate(this.app, link, this.plugin.settings);
        item.createDiv({ cls: "pd-timeline-date", text: dt ? dt.slice(2) : "Photo" });
        item.onclick = () => {
          this.activePhotoPath = link;
          this.renderSidebar();
        };
      }
    }

    // Photo action buttons (Change cover + Add growth photo)
    const coverFileInput = this.sidebarEl.createEl("input", {
      cls: "pd-file-input",
      type: "file",
      attr: { accept: "image/*" },
    });
    const growthFileInput = this.sidebarEl.createEl("input", {
      cls: "pd-file-input",
      type: "file",
      attr: { accept: "image/*" },
    });

    const photoRow = this.sidebarEl.createDiv({ cls: "pd-photo-actions" });
    const coverBtn = photoRow.createEl("button", {
      cls: "pd-btn pd-btn-sm",
      text: "\u{1F4F7} Change cover",
    });
    coverBtn.onclick = () => coverFileInput.click();

    const growthBtn = photoRow.createEl("button", {
      cls: "pd-btn pd-btn-sm",
      text: "\u{1F4F8} + Growth photo",
    });
    growthBtn.onclick = () => growthFileInput.click();

    coverFileInput.addEventListener("change", async (ev) => {
      const f = ev.target.files?.[0];
      if (!f) return;
      try {
        const buf = await f.arrayBuffer();
        const link = await saveImageBytesToVault(this.app, this.plugin.settings.imagesFolder, plant.name, buf);
        const nextPhotos = [link, ...plant.photos.filter((x) => x !== link)];
        this.activePhotoPath = link;
        await this.updatePlantFields(plant, { image: link, photos: nextPhotos });
        new Notice("Cover photo saved (<= 50 KB)!");
      } catch (err) {
        new Notice(`Photo error: ${err.message || err}`);
      }
      coverFileInput.value = "";
    });

    growthFileInput.addEventListener("change", async (ev) => {
      const f = ev.target.files?.[0];
      if (!f) return;
      try {
        const today = todayIso();
        const buf = await f.arrayBuffer();
        const link = await saveImageBytesToVault(
          this.app,
          this.plugin.settings.imagesFolder,
          `${plant.name}-${today}`,
          buf
        );
        const nextPhotos = [link, ...plant.photos.filter((x) => x !== link)];
        const updates = { photos: nextPhotos };
        if (!plant.image) updates.image = link;
        this.activePhotoPath = link;
        await this.updatePlantFields(plant, updates);
        const embedLink = link.replace(/\]\]$/, "|240]]");
        await this.appendCareLogLine(plant, `- **${today}** \u2014 \u{1F4F8} Growth photo\n  !${embedLink}`);
        new Notice("Added growth photo to timeline!");
      } catch (err) {
        new Notice(`Photo error: ${err.message || err}`);
      }
      growthFileInput.value = "";
    });

    // Quick Care Buttons (4 columns: Water, Snooze, Fertilize, Repot)
    const snoozeDays = Math.max(1, Number(this.plugin.settings.snoozeDays) || 2);
    const careRow = this.sidebarEl.createDiv({ cls: "pd-care-actions" });

    const waterBtn = careRow.createEl("button", { cls: "pd-care-btn", text: "\u{1F4A7} Water" });
    waterBtn.onclick = () => this.logCareAction(plant, "water");

    const snoozeBtn = careRow.createEl("button", { cls: "pd-care-btn", text: `\u{1F4A4} +${snoozeDays}d` });
    snoozeBtn.setAttribute("title", `Soil still moist? Snooze watering by ${snoozeDays} days`);
    snoozeBtn.onclick = () => this.snoozePlant(plant);

    const fertBtn = careRow.createEl("button", { cls: "pd-care-btn", text: "\u{1F9EA} Fertilize" });
    fertBtn.onclick = () => this.logCareAction(plant, "fertilize");

    const repotBtn = careRow.createEl("button", { cls: "pd-care-btn", text: "\u{1FAB4} Repot" });
    repotBtn.onclick = () => this.logCareAction(plant, "repot");

    // Status summary
    const statusBox = this.sidebarEl.createDiv({ cls: "pd-status-box" });
    const winterNote = plant.winterPaceActive ? ` (\u2744\uFE0F winter: ${plant.effectiveWaterInterval}d)` : "";
    statusBox.createDiv({
      text: `\u{1F4A7} Watering: ${plant.waterLabel} (last: ${plant.lastWatered || "\u2014"})${winterNote}`,
    });
    if (plant.isSnoozed && plant.snoozeUntil) {
      statusBox.createDiv({ text: `\u{1F4A4} Snoozed until: ${plant.snoozeUntil}` });
    }
    statusBox.createDiv({ text: `\u{1F9EA} Fertilizing: ${plant.fertLabel} (last: ${plant.lastFertilized || "\u2014"})` });
    statusBox.createDiv({ text: `\u{1FAB4} Last repotted: ${plant.lastRepotted || "\u2014"}` });

    // Quick Log for pests, pruning, misting, notes + recent log preview
    const qBox = this.sidebarEl.createDiv({ cls: "pd-quicklog-box" });
    qBox.createDiv({ cls: "pd-section-label", text: "Quick care & pest log" });

    const chipRow = qBox.createDiv({ cls: "pd-chip-row" });
    const logInputRow = qBox.createDiv({ cls: "pd-quicklog-input-row" });
    const logInput = logInputRow.createEl("input", {
      type: "text",
      placeholder: "Optional details (e.g. neem oil, trimmed leaf)...",
    });

    const renderChips = () => {
      chipRow.empty();
      for (const preset of QUICK_LOG_PRESETS) {
        const c = chipRow.createEl("button", {
          cls: `pd-chip${this.quickLogPreset === preset.key ? " is-active" : ""}`,
          text: `${preset.icon} ${preset.label}`,
        });
        c.onclick = () => {
          this.quickLogPreset = preset.key;
          renderChips();
          logInput.focus();
        };
      }
    };
    renderChips();

    const submitQuickLog = async () => {
      const preset = QUICK_LOG_PRESETS.find((x) => x.key === this.quickLogPreset) || QUICK_LOG_PRESETS[0];
      const detail = logInput.value.trim();
      if (preset.key === "note" && !detail) {
        new Notice("Type a note or pick a care tag first.");
        return;
      }
      const today = todayIso();
      const summary = detail ? `${preset.icon} ${preset.label}: ${detail}` : `${preset.icon} ${preset.label}`;
      await this.appendCareLogLine(plant, `- **${today}** \u2014 ${summary}`);
      await mirrorCareToDailyNote(this.app, this.plugin.settings, `- ${summary} \u2014 [[${plant.file.basename}]]`);
      logInput.value = "";
      new Notice(`Logged: ${summary}`);
      this.renderSidebar();
    };

    const logBtn = logInputRow.createEl("button", { cls: "pd-btn pd-btn-primary pd-btn-sm", text: "Log" });
    logBtn.onclick = () => submitQuickLog();
    logInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        submitQuickLog();
      }
    });

    const recentLogsEl = qBox.createDiv({ cls: "pd-recent-logs" });
    const token = ++this._sidebarRenderToken;
    this.app.vault.cachedRead(plant.file).then((text) => {
      if (token !== this._sidebarRenderToken || !recentLogsEl.isConnected) return;
      const lines = text.split(/\r?\n/);
      const logLines = lines.filter((l) => /^-\s+\*\*\d{4}-\d{2}-\d{2}\*\*/.test(l.trim())).slice(0, 4);
      if (logLines.length === 0) {
        recentLogsEl.style.display = "none";
        return;
      }
      for (const l of logLines) {
        const clean = l.trim().replace(/^-\s+/, "").replace(/\*\*/g, "").replace(/:\s*!\[\[[^\]]+\]\]/g, "").replace(/!\[\[[^\]]+\]\]/g, "").trim();
        recentLogsEl.createDiv({ cls: "pd-recent-log-line", text: clean });
      }
    });

    // Editable fields
    const form = this.sidebarEl.createDiv({ cls: "pd-field-grid" });

    const nameField = form.createDiv({ cls: "pd-field is-full" });
    nameField.createEl("label", { text: "Plant name / nickname" });
    const nameInput = nameField.createEl("input", { type: "text" });
    nameInput.value = plant.name;

    const spField = form.createDiv({ cls: "pd-field is-full" });
    spField.createEl("label", { text: "Species" });
    const spInput = spField.createEl("input", { type: "text" });
    spInput.value = plant.species;

    const roomField = form.createDiv({ cls: "pd-field" });
    roomField.createEl("label", { text: "Room" });
    const roomSel = roomField.createEl("select");
    const rooms = this.getAvailableRooms();
    if (!rooms.includes(plant.room)) rooms.unshift(plant.room);
    for (const r of rooms) {
      const o = roomSel.createEl("option", { value: r, text: r });
      if (r === plant.room) o.selected = true;
    }

    const lightField = form.createDiv({ cls: "pd-field" });
    lightField.createEl("label", { text: "Light" });
    const lightSel = lightField.createEl("select");
    for (const l of LIGHT_LEVELS) {
      const o = lightSel.createEl("option", { value: l, text: l });
      if (l === plant.light) o.selected = true;
    }

    const safetyField = form.createDiv({ cls: "pd-field is-full" });
    safetyField.createEl("label", { text: "Pet & child safety" });
    const safetySel = safetyField.createEl("select");
    for (const opt of SAFETY_OPTIONS) {
      const o = safetySel.createEl("option", { value: opt.value, text: opt.label });
      if (opt.value === plant.safety) o.selected = true;
    }

    const waterIntField = form.createDiv({ cls: "pd-field" });
    waterIntField.createEl("label", { text: "Water every (days)" });
    const waterIntInput = waterIntField.createEl("input", { type: "number", attr: { min: "1", max: "120" } });
    waterIntInput.value = String(plant.waterInterval);

    const fertIntField = form.createDiv({ cls: "pd-field" });
    fertIntField.createEl("label", { text: "Fertilize every (days)" });
    const fertIntInput = fertIntField.createEl("input", { type: "number", attr: { min: "0", max: "365" } });
    fertIntInput.value = String(plant.fertInterval);

    const potField = form.createDiv({ cls: "pd-field is-full" });
    potField.createEl("label", { text: "Pot diameter (cm)" });
    const potInput = potField.createEl("input", { type: "number", attr: { min: "0", max: "200" } });
    potInput.value = String(plant.potSizeCm || "");

    const repotLabel = this.sidebarEl.createEl("label", { cls: "pd-checkbox-row" });
    const repotCheck = repotLabel.createEl("input", { type: "checkbox" });
    repotCheck.checked = plant.needsRepot;
    repotLabel.createSpan({ text: "Needs a larger pot" });

    const saveBtn = this.sidebarEl.createEl("button", {
      cls: "pd-btn pd-btn-primary",
      text: "Save changes",
    });
    saveBtn.onclick = async () => {
      await this.updatePlantFields(plant, {
        name: nameInput.value.trim() || plant.name,
        species: spInput.value.trim(),
        room: roomSel.value,
        light: lightSel.value,
        safety: safetySel.value,
        waterInterval: Math.max(1, Number(waterIntInput.value) || 7),
        fertInterval: Math.max(0, Number(fertIntInput.value) || 0),
        potSizeCm: Math.max(0, Number(potInput.value) || 0),
        needsRepot: repotCheck.checked,
      });
      new Notice(`Saved ${nameInput.value.trim() || plant.name}`);
    };
  }

  /* ==================== CALENDAR TAB ==================== */

  renderCalendarTab(main) {
    const toolbar = main.createDiv({ cls: "pd-cal-toolbar" });

    const nav = toolbar.createDiv({ cls: "pd-cal-nav" });
    const prevBtn = nav.createEl("button", { cls: "pd-btn", text: "\u2190" });
    prevBtn.setAttribute("aria-label", "Previous month");
    prevBtn.onclick = () => {
      this.calMonth -= 1;
      if (this.calMonth < 0) {
        this.calMonth = 11;
        this.calYear -= 1;
      }
      this.calSelectedIso = formatIsoDate(new Date(this.calYear, this.calMonth, 1));
      this.renderCalendarGridAndPanel();
    };

    this.calMonthTitleEl = nav.createDiv({ cls: "pd-cal-month-title" });

    const nextBtn = nav.createEl("button", { cls: "pd-btn", text: "\u2192" });
    nextBtn.setAttribute("aria-label", "Next month");
    nextBtn.onclick = () => {
      this.calMonth += 1;
      if (this.calMonth > 11) {
        this.calMonth = 0;
        this.calYear += 1;
      }
      this.calSelectedIso = formatIsoDate(new Date(this.calYear, this.calMonth, 1));
      this.renderCalendarGridAndPanel();
    };

    const todayBtn = nav.createEl("button", { cls: "pd-btn", text: "Today" });
    todayBtn.onclick = () => {
      const now = getTodayDate();
      this.calYear = now.getFullYear();
      this.calMonth = now.getMonth();
      this.calSelectedIso = formatIsoDate(now);
      this.renderCalendarGridAndPanel();
    };

    const roomSel = toolbar.createEl("select", { cls: "pd-select" });
    roomSel.createEl("option", { value: "all", text: "All rooms" });
    for (const r of this.getAvailableRooms()) {
      const o = roomSel.createEl("option", { value: r, text: r });
      if (r === this.calRoomFilter) o.selected = true;
    }
    roomSel.addEventListener("change", (e) => {
      this.calRoomFilter = e.target.value;
      this.renderCalendarGridAndPanel();
    });

    const legend = main.createDiv({ cls: "pd-cal-legend" });
    legend.createSpan({ cls: "pd-cal-legend-item", text: "\u{1F534} Overdue" });
    legend.createSpan({ cls: "pd-cal-legend-item", text: "\u{1F4A7} Watering due" });
    legend.createSpan({ cls: "pd-cal-legend-item", text: "\u{1F9EA} Fertilizing due" });
    legend.createSpan({ cls: "pd-cal-legend-item", text: "\u2713 Completed" });
    if (this.plugin.settings.winterWaterSlowdown) {
      legend.createSpan({
        cls: "pd-cal-legend-item",
        text: `\u2744\uFE0F Winter pace (${this.plugin.settings.winterWaterMultiplier || 1.5}x Nov\u2013Feb)`,
      });
    }

    const wkRow = main.createDiv({ cls: "pd-cal-weekdays" });
    for (const wd of WEEKDAYS_MON) {
      wkRow.createDiv({ cls: "pd-cal-weekday", text: wd });
    }

    this.calGridEl = main.createDiv({ cls: "pd-cal-grid" });
    this.renderCalendarGridAndPanel();
  }

  renderCalendarGridAndPanel() {
    if (!this.calGridEl || !this.calMonthTitleEl) return;

    this.calMonthTitleEl.setText(`${MONTH_NAMES[this.calMonth]} ${this.calYear}`);
    this.calGridEl.empty();

    const scopedPlants = this.calRoomFilter === "all"
      ? this.plants
      : this.plants.filter((p) => p.room === this.calRoomFilter);

    const eventsMap = buildMonthCalendarEvents(
      scopedPlants,
      this.calYear,
      this.calMonth,
      this.plugin.settings
    );

    const firstDay = new Date(this.calYear, this.calMonth, 1);
    const daysInMonth = new Date(this.calYear, this.calMonth + 1, 0).getDate();
    const startOffset = (firstDay.getDay() + 6) % 7;
    const totalCells = Math.ceil((startOffset + daysInMonth) / 7) * 7;
    const todayStr = todayIso();

    for (let i = 0; i < totalCells; i++) {
      const dayNum = i - startOffset + 1;
      if (dayNum < 1 || dayNum > daysInMonth) {
        this.calGridEl.createDiv({ cls: "pd-cal-cell is-outside" });
        continue;
      }

      const d = new Date(this.calYear, this.calMonth, dayNum);
      const iso = formatIsoDate(d);
      const isToday = iso === todayStr;
      const isSelected = iso === this.calSelectedIso;

      const cell = this.calGridEl.createDiv({
        cls: `pd-cal-cell${isToday ? " is-today" : ""}${isSelected ? " is-selected" : ""}`,
      });
      cell.onclick = () => {
        this.calSelectedIso = iso;
        this.renderCalendarGridAndPanel();
      };

      const numRow = cell.createDiv({ cls: "pd-cal-day-num" });
      numRow.createSpan({ text: String(dayNum) });
      if (isToday) {
        numRow.createSpan({ cls: "pd-cal-today-tag", text: "Today" });
      }

      const dayEvents = eventsMap.get(iso) || [];
      if (dayEvents.length > 0) {
        const overdueCount = dayEvents.filter((e) => e.kind === "water_overdue").length;
        const waterDueCount = dayEvents.filter((e) => e.kind === "water_today" || e.kind === "water_due").length;
        const fertDueCount = dayEvents.filter((e) => e.kind === "fert_due").length;
        const doneCount = dayEvents.filter(
          (e) => e.kind === "water_done" || e.kind === "fert_done" || e.kind === "repot_done"
        ).length;

        const chips = cell.createDiv({ cls: "pd-cal-chips" });
        if (overdueCount > 0) {
          chips.createSpan({ cls: "pd-cal-chip is-overdue", text: `\u{1F4A7}${overdueCount}!` });
        }
        if (waterDueCount > 0) {
          chips.createSpan({ cls: "pd-cal-chip is-water", text: `\u{1F4A7}${waterDueCount}` });
        }
        if (fertDueCount > 0) {
          chips.createSpan({ cls: "pd-cal-chip is-fert", text: `\u{1F9EA}${fertDueCount}` });
        }
        if (doneCount > 0) {
          chips.createSpan({ cls: "pd-cal-chip is-done", text: `\u2713${doneCount}` });
        }
      }
    }

    this.renderCalendarDayPanel(eventsMap);
  }

  renderCalendarDayPanel(eventsMap) {
    if (!this.sidebarEl) return;
    this.sidebarEl.empty();
    this.sidebarEl.style.display = "flex";

    const selDate = parseIsoDate(this.calSelectedIso) || getTodayDate();
    const selIso = formatIsoDate(selDate);
    const isToday = selIso === todayIso();
    const snoozeDays = Math.max(1, Number(this.plugin.settings.snoozeDays) || 2);

    const head = this.sidebarEl.createDiv({ cls: "pd-sidebar-head" });
    head.createDiv({
      cls: "pd-day-panel-title",
      text: `${MONTH_NAMES[selDate.getMonth()]} ${selDate.getDate()}, ${selDate.getFullYear()}${isToday ? " (Today)" : ""}`,
    });

    const overdueCount = this.plants.filter((p) => p.waterState === "needs_water" && p.daysUntilWater < 0).length;
    if (!isToday && overdueCount > 0) {
      const warn = this.sidebarEl.createDiv({ cls: "pd-notice-card" });
      warn.createSpan({ text: `${overdueCount} plant(s) overdue for watering.` });
      const jumpBtn = warn.createEl("button", { cls: "pd-btn pd-btn-sm", text: "Go to Today" });
      jumpBtn.onclick = () => {
        const now = getTodayDate();
        this.calYear = now.getFullYear();
        this.calMonth = now.getMonth();
        this.calSelectedIso = formatIsoDate(now);
        this.renderCalendarGridAndPanel();
      };
    }

    const events = eventsMap.get(selIso) || [];
    if (events.length === 0) {
      const empty = this.sidebarEl.createDiv({ cls: "pd-empty" });
      empty.createDiv({ text: "No watering or fertilizing scheduled for this day." });
      return;
    }

    const byPlant = new Map();
    for (const ev of events) {
      if (!byPlant.has(ev.plant.path)) {
        byPlant.set(ev.plant.path, { plant: ev.plant, items: [] });
      }
      byPlant.get(ev.plant.path).items.push(ev);
    }

    const list = this.sidebarEl.createDiv({ cls: "pd-day-event-list" });
    for (const entry of byPlant.values()) {
      const { plant, items } = entry;
      const hasOverdue = items.some((x) => x.kind === "water_overdue");
      const hasWaterDue = items.some((x) => x.kind === "water_overdue" || x.kind === "water_today" || x.kind === "water_due");
      const hasFertDue = items.some((x) => x.kind === "fert_due");

      const card = list.createDiv({
        cls: `pd-day-event-card${hasOverdue ? " is-overdue" : ""}`,
      });

      const top = card.createDiv({ cls: "pd-day-event-top" });
      const thumb = top.createDiv({ cls: "pd-list-thumb" });
      const imgSrc = resolveImageSrc(this.app, plant.image, this.plugin.settings);
      if (imgSrc) thumb.createEl("img", { attr: { src: imgSrc, alt: plant.name } });
      else thumb.createSpan({ text: "\u{1FAB4}" });

      const info = top.createDiv({ cls: "pd-list-main" });
      info.createDiv({ cls: "pd-card-title", text: plant.name });
      const labels = items.map((it) => {
        if (it.kind === "water_overdue") return `\u{1F534} ${it.label}`;
        if (it.kind === "water_today" || it.kind === "water_due") return `\u{1F4A7} ${it.label}`;
        if (it.kind === "fert_due") return `\u{1F9EA} ${it.label}`;
        if (it.kind === "water_done") return "\u2713 \u{1F4A7} Watered";
        if (it.kind === "fert_done") return "\u2713 \u{1F9EA} Fertilized";
        if (it.kind === "repot_done") return "\u2713 \u{1FAB4} Repotted";
        return it.label;
      });
      info.createDiv({ cls: "pd-card-sub", text: `${plant.room} \u2022 ${labels.join(" / ")}` });

      const actions = card.createDiv({ cls: "pd-day-event-actions" });
      if (hasWaterDue || isToday) {
        const wBtn = actions.createEl("button", { cls: "pd-btn pd-btn-sm pd-btn-primary", text: "\u{1F4A7} Water" });
        wBtn.onclick = () => this.logCareAction(plant, "water");

        const sBtn = actions.createEl("button", { cls: "pd-btn pd-btn-sm", text: `\u{1F4A4} +${snoozeDays}d` });
        sBtn.onclick = () => this.snoozePlant(plant);
      }
      if (hasFertDue) {
        const fBtn = actions.createEl("button", { cls: "pd-btn pd-btn-sm", text: "\u{1F9EA} Fertilize" });
        fBtn.onclick = () => this.logCareAction(plant, "fertilize");
      }
      const detBtn = actions.createEl("button", { cls: "pd-btn pd-btn-sm", text: "Details \u2192" });
      detBtn.onclick = () => {
        this.selectedPath = plant.path;
        this.activeTab = "plants";
        this.renderFull();
      };
    }
  }

  /* ==================== DATA UPDATES ==================== */

  async updatePlantFields(plant, updates, opts = {}) {
    const schema = this.plugin.settings.metadataSchema || "en";
    await this.app.fileManager.processFrontMatter(plant.file, (fm) => {
      const useSv = schema === "sv" || "typ" in fm || "senast_vattnad" in fm;
      if (updates.name !== undefined) fm[useSv ? "namn" : "name"] = updates.name;
      if (updates.species !== undefined) fm[useSv ? "art" : "species"] = updates.species;
      if (updates.room !== undefined) fm[useSv ? "rum" : "room"] = updates.room;
      if (updates.light !== undefined) fm[useSv ? "ljus" : "light"] = updates.light;
      if (updates.safety !== undefined) {
        const key = useSv ? "sakerhet" : "safety";
        if (updates.safety) fm[key] = updates.safety;
        else delete fm[key];
      }
      if (updates.waterInterval !== undefined) fm[useSv ? "vattningsintervall" : "water_interval_days"] = updates.waterInterval;
      if (updates.fertInterval !== undefined) fm[useSv ? "godslingsintervall" : "fertilize_interval_days"] = updates.fertInterval;
      if (updates.potSizeCm !== undefined) fm[useSv ? "kruka_cm" : "pot_size_cm"] = updates.potSizeCm;
      if (updates.needsRepot !== undefined) fm[useSv ? "behover_storre_kruka" : "needs_repot"] = updates.needsRepot;
      if (updates.image !== undefined) fm[useSv ? "bild" : "image"] = updates.image;
      if (updates.photos !== undefined) fm[useSv ? "foton" : "photos"] = updates.photos;
      if (updates.lastWatered !== undefined) fm[useSv ? "senast_vattnad" : "last_watered"] = updates.lastWatered;
      if (updates.lastFertilized !== undefined) fm[useSv ? "senast_godslad" : "last_fertilized"] = updates.lastFertilized;
      if (updates.lastRepotted !== undefined) fm[useSv ? "senast_omplanterad" : "last_repotted"] = updates.lastRepotted;
      if (updates.snoozeUntil !== undefined) {
        const sKey = useSv ? "vattning_snooze_till" : "water_snooze_until";
        if (updates.snoozeUntil) fm[sKey] = updates.snoozeUntil;
        else delete fm[sKey];
      }
    });

    Object.assign(plant, updates);
    computePlantStatus(plant, this.plugin.settings);

    if (!opts.skipRender) {
      if (this.activeTab === "plants") {
        this.renderPills();
        this.renderListArea();
        this.refreshWaterAllButton();
        this.renderSidebar();
      } else if (this.activeTab === "calendar") {
        this.renderCalendarGridAndPanel();
      }
    }
  }

  async appendCareLogLine(plant, logLine) {
    const schema = this.plugin.settings.metadataSchema || "en";
    const raw = await this.app.vault.read(plant.file);
    const defHeading = schema === "sv" ? "## \u{1FAB4} Sk\u00F6tsellogg" : "## \u{1FAB4} Care Log";
    const updated = insertUnderHeading(
      raw,
      ["## \u{1FAB4} Care Log", "## \u{1FAB4} Sk\u00F6tsellogg", "## ?? Care Log", "## ?? Sk?tsellogg"],
      defHeading,
      logLine
    );
    await this.app.vault.modify(plant.file, updated);
  }

  async snoozePlant(plant) {
    const days = Math.max(1, Number(this.plugin.settings.snoozeDays) || 2);
    const today = getTodayDate();
    const curSnooze = parseIsoDate(plant.snoozeUntil);
    const base = curSnooze && curSnooze > today ? curSnooze : today;
    const targetIso = formatIsoDate(addDays(base, days));
    await this.updatePlantFields(plant, { snoozeUntil: targetIso });
    new Notice(`\u{1F4A4} Snoozed ${plant.name} until ${targetIso}`);
  }

  async logCareAction(plant, action, opts = {}) {
    const today = todayIso();
    const updates = {};
    let logLine = "";
    let dailyLine = "";

    if (action === "water") {
      updates.lastWatered = today;
      updates.snoozeUntil = "";
      logLine = `- **${today}** \u2014 \u{1F4A7} Watered`;
      dailyLine = `- \u{1F4A7} Watered [[${plant.file.basename}]]`;
    } else if (action === "fertilize") {
      updates.lastFertilized = today;
      logLine = `- **${today}** \u2014 \u{1F9EA} Fertilized`;
      dailyLine = `- \u{1F9EA} Fertilized [[${plant.file.basename}]]`;
    } else if (action === "repot") {
      updates.lastRepotted = today;
      updates.needsRepot = false;
      logLine = `- **${today}** \u2014 \u{1FAB4} Repotted${plant.potSizeCm ? ` (\u00D8 ${plant.potSizeCm} cm)` : ""}`;
      dailyLine = `- \u{1FAB4} Repotted [[${plant.file.basename}]]`;
    }

    await this.updatePlantFields(plant, updates, { skipRender: Boolean(opts.silent) });
    await this.appendCareLogLine(plant, logLine);
    if (dailyLine) {
      await mirrorCareToDailyNote(this.app, this.plugin.settings, dailyLine);
    }

    if (!opts.silent) {
      const msg =
        action === "water" ? `\u{1F4A7} Watered ${plant.name}` :
        action === "fertilize" ? `\u{1F9EA} Fertilized ${plant.name}` :
        `\u{1FAB4} Repotted ${plant.name}`;
      new Notice(msg);
    }
  }

  /* ==================== FIND PLANT TAB ==================== */

  renderFindTab(main) {
    const box = main.createDiv({ cls: "pd-find-box" });

    if (this.previewDraft) {
      this.renderPreviewPanel(box);
      return;
    }

    const providerRow = box.createDiv({ cls: "pd-provider-row" });
    const inatBtn = providerRow.createEl("button", {
      cls: `pd-pill${this.searchProvider === "inaturalist" ? " is-active" : ""}`,
      text: "\u{1F33F} iNaturalist (No API key)",
    });
    inatBtn.onclick = () => {
      this.searchProvider = "inaturalist";
      this.findError = "";
      this.renderFull();
    };

    const fcBtn = providerRow.createEl("button", {
      cls: `pd-pill${this.searchProvider === "floracodex" ? " is-active" : ""}`,
      text: "\u{1F4DA} Flora Codex (API key)",
    });
    fcBtn.onclick = () => {
      this.searchProvider = "floracodex";
      this.findError = "";
      this.renderFull();
    };

    const searchRow = box.createDiv({ cls: "pd-controls-row" });
    const qInput = searchRow.createEl("input", {
      cls: "pd-search-input",
      type: "search",
      placeholder: this.searchProvider === "inaturalist"
        ? "Search iNaturalist plants (e.g. Monstera, Pothos, Peace Lily)..."
        : "Search Flora Codex (e.g. Monstera, Ficus, Pothos)...",
    });
    qInput.value = this.findQuery;
    qInput.addEventListener("input", (e) => {
      this.findQuery = e.target.value;
    });
    qInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        this.runPlantSearch();
      }
    });

    const searchBtn = searchRow.createEl("button", {
      cls: "pd-btn pd-btn-primary",
      text: this.findLoading ? "Searching..." : "\u{1F50D} Search",
    });
    searchBtn.disabled = this.findLoading;
    searchBtn.onclick = () => this.runPlantSearch();

    const manualBtn = searchRow.createEl("button", {
      cls: "pd-btn",
      text: "+ Add manually",
    });
    manualBtn.onclick = () => {
      this.previewDraft = this.createEmptyDraft({ name: this.findQuery.trim() });
      this.renderFull();
    };

    if (!this.plugin.settings.onlineSearchEnabled) {
      const note = box.createDiv({ cls: "pd-notice-card" });
      note.createSpan({ text: "Online search is disabled in settings. Use + Add manually to work 100% offline." });
    } else if (this.findError) {
      const note = box.createDiv({ cls: "pd-notice-card" });
      note.createSpan({ text: this.findError });
      if (this.searchProvider === "floracodex") {
        const setBtn = note.createEl("button", { cls: "pd-btn", text: "Open Settings" });
        setBtn.onclick = () => {
          this.app.setting.open();
          this.app.setting.openTabById(this.plugin.manifest.id);
        };
      }
    }

    if (this.findResults.length > 0) {
      const grid = box.createDiv({ cls: "pd-grid" });
      for (const item of this.findResults) {
        const card = grid.createDiv({ cls: "pd-card" });
        card.onclick = () => {
          this.previewDraft = this.createEmptyDraft({
            name: item.name,
            species: item.species,
            family: item.family,
            imageUrl: item.imageUrl,
          });
          this.renderFull();
        };

        const media = card.createDiv({ cls: "pd-card-media" });
        if (item.imageUrl) {
          media.createEl("img", { attr: { src: item.imageUrl, alt: item.name, loading: "lazy" } });
        } else {
          media.createDiv({ cls: "pd-placeholder", text: "\u{1F33F}" });
        }

        const info = card.createDiv({ cls: "pd-card-info" });
        info.createDiv({ cls: "pd-card-title", text: item.name });
        info.createDiv({ cls: "pd-card-sub", text: item.species || item.family || "Plant result" });
      }
    } else if (!this.findLoading && !this.findError) {
      const empty = box.createDiv({ cls: "pd-empty" });
      empty.createDiv({
        text: this.searchProvider === "inaturalist"
          ? "Search iNaturalist (no API key required) to prefill species and photo, or click + Add manually."
          : "Search Flora Codex to prefill species and image, or click + Add manually.",
      });
    }
  }

  async runPlantSearch() {
    if (this.searchProvider === "inaturalist") {
      await this.runINaturalistSearch();
    } else {
      await this.runFloraCodexSearch();
    }
  }

  async runINaturalistSearch() {
    const q = this.findQuery.trim();
    if (!q) {
      new Notice("Enter a plant name to search.");
      return;
    }
    if (!this.plugin.settings.onlineSearchEnabled) {
      this.findError = "Online search is turned off in PlantDeck settings.";
      this.renderFull();
      return;
    }

    this.findLoading = true;
    this.findError = "";
    this.renderFull();

    try {
      const encQ = encodeURIComponent(q);
      // taxon_id=47126 restricts results to Kingdom Plantae
      const url = `https://api.inaturalist.org/v1/taxa?q=${encQ}&taxon_id=47126&per_page=24`;
      const res = await requestUrl({
        url,
        method: "GET",
        headers: { Accept: "application/json" },
        throw: false,
      });
      if (res.status < 200 || res.status >= 300) {
        throw new Error(`iNaturalist returned HTTP ${res.status}. Try again or click + Add manually.`);
      }
      const rows = Array.isArray(res.json?.results) ? res.json.results : [];
      this.findResults = rows.map((item) => {
        const common = item.preferred_common_name || item.english_common_name || "";
        const sci = item.name || "";
        const prettyCommon = common
          ? common.replace(/\b\w/g, (ch) => ch.toUpperCase())
          : sci;
        const photo = item.default_photo || {};
        return {
          name: prettyCommon || "Unnamed plant",
          species: sci,
          family: item.rank ? `iNaturalist (${item.rank})` : "iNaturalist",
          imageUrl: photo.medium_url || photo.url || "",
        };
      });

      if (this.findResults.length === 0) {
        this.findError = `No plant matches for "${q}" on iNaturalist. Try the Latin name or click + Add manually.`;
      }
    } catch (err) {
      this.findResults = [];
      this.findError = err?.message || "Could not reach iNaturalist.";
    } finally {
      this.findLoading = false;
      this.renderFull();
    }
  }

  async runFloraCodexSearch() {
    const q = this.findQuery.trim();
    if (!q) {
      new Notice("Enter a plant name to search.");
      return;
    }
    if (!this.plugin.settings.onlineSearchEnabled) {
      this.findError = "Online search is turned off in PlantDeck settings.";
      this.renderFull();
      return;
    }

    const apiKey = await this.plugin.getApiKey();
    if (!apiKey) {
      this.findError = "Add your free Flora Codex API key in Settings -> PlantDeck, or switch to iNaturalist (no key needed).";
      this.renderFull();
      return;
    }

    this.findLoading = true;
    this.findError = "";
    this.renderFull();

    try {
      const base = (this.plugin.settings.floraCodexBaseUrl || "https://api.floracodex.com").replace(/\/+$/, "");
      const encQ = encodeURIComponent(q);
      const encK = encodeURIComponent(apiKey);
      const candidates = [
        `${base}/v1/species/search?q=${encQ}&key=${encK}`,
        `${base}/v1/plants/search?q=${encQ}&token=${encK}`,
        `${base}/v2/species/search?q=${encQ}&key=${encK}`,
      ];

      let data = null;
      let lastStatus = 0;

      for (const url of candidates) {
        const res = await requestUrl({
          url,
          method: "GET",
          headers: {
            Accept: "application/json",
            Authorization: `Bearer ${apiKey}`,
          },
          throw: false,
        });
        lastStatus = res.status;
        if (res.status >= 200 && res.status < 300) {
          data = res.json;
          break;
        }
        if (res.status === 401 || res.status === 403) {
          throw new Error("Flora Codex rejected the API key (401/403). Check your key in Settings.");
        }
      }

      if (!data) {
        throw new Error(`Flora Codex search returned HTTP ${lastStatus}. Try iNaturalist or add manually.`);
      }

      const rows = Array.isArray(data.data) ? data.data : (Array.isArray(data.results) ? data.results : []);
      this.findResults = rows.slice(0, 24).map((item) => ({
        name: item.common_name || item.scientific_name || "Unnamed plant",
        species: item.scientific_name || "",
        family: item.family_common_name || item.family || "",
        imageUrl: item.image_url || "",
      }));

      if (this.findResults.length === 0) {
        this.findError = `No matches for "${q}" in Flora Codex. Try iNaturalist or click + Add manually.`;
      }
    } catch (err) {
      this.findResults = [];
      this.findError = err?.message || "Could not reach Flora Codex.";
    } finally {
      this.findLoading = false;
      this.renderFull();
    }
  }

  buildPreviewMarkdown(draft) {
    const schema = this.plugin.settings.metadataSchema || "en";
    const today = todayIso();
    const imgLine = draft.localImageName
      ? `[[${draft.localImageName}]]`
      : (draft.imageUrl ? (this.plugin.settings.downloadImagesLocally ? `[[${sanitizeFileName(draft.name).toLowerCase().replace(/\s+/g, "-")}.jpg]]` : draft.imageUrl) : "");

    if (schema === "sv") {
      const lines = [
        "---",
        "typ: planta",
        "miljo: indoor",
        `namn: "${(draft.name || "").replace(/"/g, '\\"')}"`,
        `art: "${(draft.species || "").replace(/"/g, '\\"')}"`,
        `rum: "${(draft.room || "").replace(/"/g, '\\"')}"`,
        `ljus: "${(draft.light || "").replace(/"/g, '\\"')}"`,
      ];
      if (draft.safety) lines.push(`sakerhet: ${draft.safety}`);
      lines.push(
        `vattningsintervall: ${draft.waterInterval}`,
        `senast_vattnad: ${draft.lastWatered}`,
        `godslingsintervall: ${draft.fertInterval}`,
        `kruka_cm: ${draft.potSizeCm}`,
        "behover_storre_kruka: false",
        `bild: "${imgLine}"`,
        `skapad: ${today}`,
        "---",
        "",
        `# ${draft.name || "Ny planta"}`,
        "",
        "## \u{1FAB4} Sk\u00F6tsellogg",
        `- **${today}** \u2014 \u{1F331} Lagd till i PlantDeck`,
        "",
        "## \u{1F4DD} Anteckningar",
        ""
      );
      return lines.join("\n");
    }

    const lines = [
      "---",
      "type: plant",
      "environment: indoor",
      `name: "${(draft.name || "").replace(/"/g, '\\"')}"`,
      `species: "${(draft.species || "").replace(/"/g, '\\"')}"`,
      `room: "${(draft.room || "").replace(/"/g, '\\"')}"`,
      `light: "${(draft.light || "").replace(/"/g, '\\"')}"`,
    ];
    if (draft.safety) lines.push(`safety: ${draft.safety}`);
    lines.push(
      `water_interval_days: ${draft.waterInterval}`,
      `last_watered: ${draft.lastWatered}`,
      `fertilize_interval_days: ${draft.fertInterval}`,
      `pot_size_cm: ${draft.potSizeCm}`,
      "needs_repot: false",
      `image: "${imgLine}"`,
      `created: ${today}`,
      "---",
      "",
      `# ${draft.name || "New Plant"}`,
      "",
      "## \u{1FAB4} Care Log",
      `- **${today}** \u2014 \u{1F331} Added to PlantDeck`,
      "",
      "## \u{1F4DD} Notes",
      ""
    );
    return lines.join("\n");
  }

  renderPreviewPanel(box) {
    const draft = this.previewDraft;
    const panel = box.createDiv({ cls: "pd-preview-panel" });

    const head = panel.createDiv({ cls: "pd-sidebar-head" });
    head.createEl("strong", { text: "Preview & Create Plant Note" });
    const backBtn = head.createEl("button", { cls: "pd-btn", text: "\u2190 Back" });
    backBtn.onclick = () => {
      this.previewDraft = null;
      this.renderFull();
    };

    const form = panel.createDiv({ cls: "pd-field-grid" });
    let yamlPre = null;
    const updatePreview = () => {
      if (yamlPre) yamlPre.setText(this.buildPreviewMarkdown(draft));
    };

    const addInput = (label, key, type = "text", full = false) => {
      const f = form.createDiv({ cls: `pd-field${full ? " is-full" : ""}` });
      f.createEl("label", { text: label });
      const inp = f.createEl("input", { type });
      inp.value = String(draft[key] ?? "");
      inp.addEventListener("input", (e) => {
        draft[key] = type === "number" ? (Number(e.target.value) || 0) : e.target.value;
        updatePreview();
      });
    };

    addInput("Plant name / nickname", "name", "text", true);
    addInput("Species (optional)", "species", "text", true);

    const roomField = form.createDiv({ cls: "pd-field" });
    roomField.createEl("label", { text: "Room" });
    const roomSel = roomField.createEl("select");
    for (const r of this.getAvailableRooms()) {
      const o = roomSel.createEl("option", { value: r, text: r });
      if (r === draft.room) o.selected = true;
    }
    roomSel.addEventListener("change", (e) => {
      draft.room = e.target.value;
      updatePreview();
    });

    const lightField = form.createDiv({ cls: "pd-field" });
    lightField.createEl("label", { text: "Light level" });
    const lightSel = lightField.createEl("select");
    for (const l of LIGHT_LEVELS) {
      const o = lightSel.createEl("option", { value: l, text: l });
      if (l === draft.light) o.selected = true;
    }
    lightSel.addEventListener("change", (e) => {
      draft.light = e.target.value;
      updatePreview();
    });

    const safetyField = form.createDiv({ cls: "pd-field is-full" });
    safetyField.createEl("label", { text: "Pet & child safety" });
    const safetySel = safetyField.createEl("select");
    for (const opt of SAFETY_OPTIONS) {
      const o = safetySel.createEl("option", { value: opt.value, text: opt.label });
      if (opt.value === draft.safety) o.selected = true;
    }
    safetySel.addEventListener("change", (e) => {
      draft.safety = e.target.value;
      updatePreview();
    });

    addInput("Water every (days)", "waterInterval", "number");
    addInput("Fertilize every (days)", "fertInterval", "number");
    addInput("Pot diameter (cm)", "potSizeCm", "number");
    addInput("Last watered", "lastWatered", "date");

    const fileInput = panel.createEl("input", {
      cls: "pd-file-input",
      type: "file",
      attr: { accept: "image/*" },
    });
    const photoRow = panel.createDiv({ cls: "pd-controls-row" });
    const uploadBtn = photoRow.createEl("button", {
      cls: "pd-btn",
      text: draft.localImageName ? `\u{1F4F7} Selected: ${draft.localImageName}` : "\u{1F4F7} Pick local photo",
    });
    uploadBtn.onclick = () => fileInput.click();
    fileInput.addEventListener("change", async (ev) => {
      const f = ev.target.files?.[0];
      if (!f) return;
      draft.localImageBytes = await f.arrayBuffer();
      draft.localImageName = f.name;
      uploadBtn.setText(`\u{1F4F7} Selected: ${f.name}`);
      updatePreview();
    });

    yamlPre = panel.createEl("pre", { cls: "pd-yaml-preview" });
    updatePreview();

    const createBtn = panel.createEl("button", {
      cls: "pd-btn pd-btn-primary",
      text: "Create Plant Note",
    });
    createBtn.onclick = async () => {
      if (!draft.name.trim()) {
        new Notice("Give the plant a name first.");
        return;
      }
      await this.createPlantNote(draft);
    };
  }

  async createPlantNote(draft) {
    const folder = normalizePath(this.plugin.settings.plantsFolder || "Plants");
    await ensureFolder(this.app, folder);

    let savedImageLink = "";
    if (draft.localImageBytes) {
      try {
        savedImageLink = await saveImageBytesToVault(
          this.app,
          this.plugin.settings.imagesFolder,
          draft.name,
          draft.localImageBytes
        );
      } catch (e) {
        new Notice(`Photo skipped: ${e.message || e}`);
      }
    } else if (draft.imageUrl && this.plugin.settings.onlineSearchEnabled) {
      if (this.plugin.settings.downloadImagesLocally) {
        try {
          const res = await requestUrl({ url: draft.imageUrl, method: "GET", throw: false });
          if (res.status >= 200 && res.status < 300 && res.arrayBuffer) {
            savedImageLink = await saveImageBytesToVault(
              this.app,
              this.plugin.settings.imagesFolder,
              draft.name,
              res.arrayBuffer
            );
          }
        } catch (e) {
          savedImageLink = draft.imageUrl;
        }
      } else {
        savedImageLink = draft.imageUrl;
      }
    }

    const finalDraft = { ...draft, localImageName: "", imageUrl: "" };
    let md = this.buildPreviewMarkdown(finalDraft);
    md = md.replace(/^(image|bild):\s*".*"$/m, `$1: "${savedImageLink}"`);

    const baseName = sanitizeFileName(draft.name);
    let filePath = normalizePath(`${folder}/${baseName}.md`);
    let n = 1;
    while (this.app.vault.getAbstractFileByPath(filePath)) {
      filePath = normalizePath(`${folder}/${baseName} (${n}).md`);
      n += 1;
    }

    const createdFile = await this.app.vault.create(filePath, md);
    this.previewDraft = null;
    this.activeTab = "plants";
    this.selectedPath = createdFile.path;

    window.setTimeout(() => {
      this.loadPlants();
      this.renderFull();
    }, 120);

    new Notice(`Added ${draft.name} to PlantDeck!`);
  }
}

class PlantDeckSettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  async display() {
    const { containerEl } = this;
    containerEl.empty();

    new Setting(containerEl).setName("Core Setup").setHeading();

    new Setting(containerEl)
      .setName("Plants folder")
      .setDesc("Folder where PlantDeck reads and creates plant notes.")
      .addText((t) =>
        t
          .setPlaceholder("Plants")
          .setValue(this.plugin.settings.plantsFolder)
          .onChange(async (v) => {
            this.plugin.settings.plantsFolder = normalizePath(v.trim() || "Plants");
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Images folder")
      .setDesc("Folder for uploaded and downloaded local plant photos (auto-compressed to <= 50 KB).")
      .addText((t) =>
        t
          .setPlaceholder("Plants/Images")
          .setValue(this.plugin.settings.imagesFolder)
          .onChange(async (v) => {
            this.plugin.settings.imagesFolder = normalizePath(v.trim() || "Plants/Images");
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Rooms")
      .setDesc("Comma-separated list of indoor rooms.")
      .addText((t) =>
        t
          .setValue(this.plugin.settings.roomsList)
          .onChange(async (v) => {
            this.plugin.settings.roomsList = v;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Metadata schema")
      .setDesc("Language for newly created YAML frontmatter keys.")
      .addDropdown((d) =>
        d
          .addOption("en", "English")
          .addOption("sv", "Swedish")
          .setValue(this.plugin.settings.metadataSchema)
          .onChange(async (v) => {
            this.plugin.settings.metadataSchema = v;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl).setName("Watering & Seasonal Care").setHeading();

    new Setting(containerEl)
      .setName("Snooze duration (days)")
      .setDesc("How many days the snooze button postpones watering when soil is still moist.")
      .addText((t) =>
        t
          .setPlaceholder("2")
          .setValue(String(this.plugin.settings.snoozeDays ?? 2))
          .onChange(async (v) => {
            const num = Math.max(1, Math.min(14, Number(v) || 2));
            this.plugin.settings.snoozeDays = num;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Winter watering pace (Nov\u2013Feb)")
      .setDesc("Automatically stretch watering intervals during dark winter months to prevent overwatering.")
      .addToggle((t) =>
        t.setValue(Boolean(this.plugin.settings.winterWaterSlowdown)).onChange(async (v) => {
          this.plugin.settings.winterWaterSlowdown = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Winter interval multiplier")
      .setDesc("Example: 1.5x stretches a 7-day interval to 11 days during Nov\u2013Feb.")
      .addDropdown((d) =>
        d
          .addOption("1.25", "1.25x (mild slowdown)")
          .addOption("1.5", "1.5x (recommended)")
          .addOption("1.75", "1.75x (strong slowdown)")
          .addOption("2", "2.0x (half frequency)")
          .setValue(String(this.plugin.settings.winterWaterMultiplier ?? 1.5))
          .onChange(async (v) => {
            this.plugin.settings.winterWaterMultiplier = Number(v) || 1.5;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Pause fertilizing alerts in winter")
      .setDesc("Suppress fertilizing due badges during Nov\u2013Feb.")
      .addToggle((t) =>
        t.setValue(this.plugin.settings.pauseFertilizeWinter).onChange(async (v) => {
          this.plugin.settings.pauseFertilizeWinter = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl).setName("Daily Note Mirroring").setHeading();

    new Setting(containerEl)
      .setName("Mirror care actions to Daily Note")
      .setDesc("Automatically append watering, fertilizing, repotting, and quick-log lines to today's Daily Note.")
      .addToggle((t) =>
        t.setValue(Boolean(this.plugin.settings.mirrorDailyNote)).onChange(async (v) => {
          this.plugin.settings.mirrorDailyNote = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Daily Notes folder")
      .setDesc("Leave empty to auto-detect from Obsidian's Daily Notes plugin. Supports nested YYYY/MM folders.")
      .addText((t) =>
        t
          .setPlaceholder("Auto-detect")
          .setValue(this.plugin.settings.dailyNoteFolder || "")
          .onChange(async (v) => {
            this.plugin.settings.dailyNoteFolder = v.trim();
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Daily Note heading")
      .setDesc("Heading under which PlantDeck logs care actions.")
      .addText((t) =>
        t
          .setPlaceholder("## Plant Care")
          .setValue(this.plugin.settings.dailyNoteHeading || "## \u{1FAB4} Plant Care")
          .onChange(async (v) => {
            this.plugin.settings.dailyNoteHeading = v.trim();
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl).setName("Online Search (iNaturalist & Flora Codex)").setHeading();

    new Setting(containerEl)
      .setName("Enable online search & image downloads")
      .setDesc("Turn off to keep PlantDeck 100% offline.")
      .addToggle((t) =>
        t.setValue(this.plugin.settings.onlineSearchEnabled).onChange(async (v) => {
          this.plugin.settings.onlineSearchEnabled = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Default search provider")
      .setDesc("iNaturalist requires no API key; Flora Codex uses your personal key below.")
      .addDropdown((d) =>
        d
          .addOption("inaturalist", "iNaturalist (No API key)")
          .addOption("floracodex", "Flora Codex (API key)")
          .setValue(this.plugin.settings.defaultSearchProvider || "inaturalist")
          .onChange(async (v) => {
            this.plugin.settings.defaultSearchProvider = v;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Download search images locally")
      .setDesc("Save validated plant images locally inside your vault (compressed to <= 50 KB).")
      .addToggle((t) =>
        t.setValue(this.plugin.settings.downloadImagesLocally).onChange(async (v) => {
          this.plugin.settings.downloadImagesLocally = v;
          await this.plugin.saveSettings();
        })
      );

    const existingKey = await this.plugin.getApiKey();
    new Setting(containerEl)
      .setName("Flora Codex API key (optional)")
      .setDesc("Free personal key from floracodex.com. Stored in SecretStorage when supported.")
      .addText((t) => {
        t.inputEl.type = "password";
        t.setPlaceholder("Paste Flora Codex API key")
          .setValue(existingKey)
          .onChange(async (v) => {
            await this.plugin.setApiKey(v.trim());
          });
      });

    new Setting(containerEl)
      .setName("Flora Codex API base URL")
      .setDesc("Default: https://api.floracodex.com")
      .addText((t) =>
        t
          .setPlaceholder("https://api.floracodex.com")
          .setValue(this.plugin.settings.floraCodexBaseUrl)
          .onChange(async (v) => {
            this.plugin.settings.floraCodexBaseUrl = v.trim() || "https://api.floracodex.com";
            await this.plugin.saveSettings();
          })
      );
  }
}

module.exports = class PlantDeckPlugin extends Plugin {
  async onload() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());

    this.registerView(VIEW_TYPE_PLANTDECK, (leaf) => new PlantDeckView(leaf, this));

    this.addRibbonIcon("leaf", "Open PlantDeck", () => {
      this.activateView();
    });

    this.addCommand({
      id: "open-library",
      name: "Open plant library",
      callback: () => this.activateView(),
    });

    this.addCommand({
      id: "add-plant-manually",
      name: "Add new plant manually",
      callback: async () => {
        const view = await this.activateView();
        if (view) view.openManualAdd();
      },
    });

    this.addSettingTab(new PlantDeckSettingTab(this.app, this));
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }

  async getApiKey() {
    try {
      if (this.app.secretStorage && typeof this.app.secretStorage.getSecret === "function") {
        const val = await this.app.secretStorage.getSecret(SECRET_KEY_ID);
        if (val) return val;
      }
    } catch (e) {}
    return this.settings.floraCodexApiKey || "";
  }

  async setApiKey(value) {
    try {
      if (this.app.secretStorage && typeof this.app.secretStorage.setSecret === "function") {
        await this.app.secretStorage.setSecret(SECRET_KEY_ID, value);
        if (this.settings.floraCodexApiKey) {
          this.settings.floraCodexApiKey = "";
          await this.saveSettings();
        }
        return;
      }
    } catch (e) {}
    this.settings.floraCodexApiKey = value;
    await this.saveSettings();
  }

  async activateView() {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(VIEW_TYPE_PLANTDECK)[0];
    if (!leaf) {
      leaf = workspace.getLeaf(true);
      await leaf.setViewState({ type: VIEW_TYPE_PLANTDECK, active: true });
    }
    workspace.revealLeaf(leaf);
    return leaf.view instanceof PlantDeckView ? leaf.view : null;
  }
};
