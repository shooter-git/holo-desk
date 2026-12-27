/**
 * Sessions as text a person or the AI can read: an overview, and a track's notes bar by bar.
 */

import { isNoteEdited } from './audio-notes.ts';
import { automationTargets } from './automation.ts';
import { busRoles, shownBuses } from './bus-order.ts';
import { frozenState } from './freeze.ts';
import { keyText } from './keysig.ts';
import { midiMessageWords, midiTargetWords } from './midi-map.ts';
import { type MiddleC, noteName } from './notation.ts';
import { trackLanes } from './performance-player.ts';
import { pluginDef } from './plugins.ts';
import { SAMPLE_MODES, sampleValue } from './sample.ts';
import { formatBarBeat, meterAt, ticksPerBeat, tickToBarBeat, tickToSeconds } from './time.ts';
import type { AudioNotes, Channel, Instrument, Note, Project, Track } from './types.ts';
import { projectEnd } from './validate.ts';
import { warmthPlace, warmthText } from './warmth.ts';

/** An instrument in words, for a list of tracks. `project`: the song, where another track's plugin plays it. */
export function describeInstrument(i: Instrument, project?: Project): string {
  if (i.type === 'sampler') {
    // a kit's knobs where they've been turned (holo kit shows them all)
    const knobs = Object.entries(i.params ?? {}).map(([k, v]) => `${k}=${Math.round(v * 100) / 100}`);
    return knobs.length ? `${i.pack}/${i.name} (${knobs.join(' ')})` : `${i.pack}/${i.name}`;
  }
  if (i.type === 'performance') return `${i.pack}/${i.name} (on the Performance player)`;
  if (i.type === 'glass') return i.line ? 'Glass Line' : 'Glass';
  if (i.type === 'synth') return `synth "${i.preset}"`;
  if (i.type === 'sample')
    return `sample:${i.file} (${SAMPLE_MODES[sampleValue(i, 'mode')] ?? 'Classic'}${i.slices?.length ? `, ${i.slices.length + 1} slices` : ''})`;
  // an installed plugin, and the computer it plays on
  if (i.type === 'plugin')
    return `plugin:${i.plugin.name} (${i.plugin.format.toUpperCase()}${i.hostName ? `, on ${i.hostName}` : ''}${i.channel && i.channel > 1 ? `, MIDI channel ${i.channel}` : ''})`;
  if (i.type === 'plugin-of') {
    const owner = project?.tracks.find((t) => t.id === i.track)?.name;
    return `${owner ? `${owner}'s` : "another track's"} plugin, on MIDI channel ${i.channel}`;
  }
  return 'no instrument';
}

function describeInput(t: Track): string {
  const i = t.audioInput ?? { input: 0, channels: 1 };
  return i.channels === 2 ? `${i.input + 1}-${i.input + 2}` : `${i.input + 1}`;
}

const db = (v: number) => (v <= -144 ? '-∞' : `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`);

/** Where a channel plays other than Stereo Out, and what it sends: "sends Hall -12.0 dB, Delay -18.0 dB pre-fader; into Drums". */
function routingText(project: Project, c: Channel): string {
  const name = (id: string) => project.buses.find((b) => b.id === id)?.name ?? id;
  const parts: string[] = [];
  if (c.sends.length)
    parts.push(`sends ${c.sends.map((s) => `${name(s.bus)} ${db(s.level)}${s.pre ? ' pre-fader' : ''}`).join(', ')}`);
  if (c.output && c.output !== 'master') parts.push(`into ${name(c.output)}`);
  return parts.join('; ');
}

/** An audio region's notes: "12 of 140 notes edited", "140 notes found, none edited", and whether the edits are off. */
function notesText(notes: AudioNotes): string {
  const edited = notes.n.filter(isNoteEdited).length;
  const total = `${notes.n.length} note${notes.n.length === 1 ? '' : 's'}`;
  const text = edited ? `${edited} of ${total} edited` : `${total} found, none edited`;
  return notes.off && edited ? `${text} (edits off)` : text;
}

export function describeProject(project: Project): string {
  const end = projectEnd(project);
  const bars = tickToBarBeat(project.meter, end - 1).bar;
  const m = project.meter[0];
  const lines = [
    `"${project.title}" (id ${project.id}, revision ${project.revision})`,
    `  ${project.tempo.map((t) => `${t.bpm} bpm at ${formatBarBeat(project.meter, t.tick)}`).join(', ')}; ` +
      `${project.meter.map((x) => `${x.num}/${x.den}${x.groups ? ` (${x.groups.join('+')})` : ''}`).join(', ')}; ` +
      `${project.key ?? 'no key set'}; ${bars} bars, ${tickToSeconds(project.tempo, end).toFixed(1)} s`,
    `  cycle ${project.cycle.on ? 'on' : 'off'}: ${formatBarBeat(project.meter, project.cycle.start)} to ${formatBarBeat(project.meter, project.cycle.end)}`,
  ];
  if (m?.groups) lines.push(`  felt as ${m.groups.join('+')}`);
  if (m?.pickup) lines.push(`  starts with a pickup of ${+(m.pickup / ticksPerBeat(m)).toFixed(3)} beat(s): bar 0`);
  const changes = (project.keys ?? []).filter((k) => k.tick > 0);
  if (changes.length) {
    lines.push(
      `  key changes: ${changes.map((k) => `${keyText(k)} at ${formatBarBeat(project.meter, k.tick)}`).join('; ')}`,
    );
  }
  if (project.form?.length) {
    lines.push(
      `  form: ${project.form
        .map((f) => {
          const at = formatBarBeat(project.meter, f.tick);
          if (f.k === 'end') return `repeat end${f.times && f.times !== 2 ? ` (×${f.times})` : ''} at ${at}`;
          if (f.k === 'ending') return `ending ${(f.passes ?? [1]).join(',')} at ${at}`;
          if (f.k === 'dc' || f.k === 'ds')
            return `${f.k === 'dc' ? 'D.C.' : 'D.S.'}${f.al ? ` al ${f.al === 'fine' ? 'Fine' : 'Coda'}` : ''} at ${at}`;
          return `${{ start: 'repeat start', segno: 'segno', coda: 'coda', toCoda: 'to coda', fine: 'Fine' }[f.k]} at ${at}`;
        })
        .join('; ')}`,
    );
  }
  if (project.loop) {
    lines.push(
      `  a loop: ${formatBarBeat(project.meter, project.loop.start)} to ${formatBarBeat(project.meter, project.loop.end)}` +
        ` (renders play it as it loops forever), then ${project.loop.tail} s of its start`,
    );
  }
  if (project.finish) {
    const f = project.finish;
    lines.push(
      `  finished to ${f.lufs} LUFS under ${f.ceiling} dBTP${f.glue ? ', glued' : ''} (low cut ${f.lowcut} Hz, tilt ${f.tilt > 0 ? '+' : ''}${f.tilt} dB)`,
    );
  }
  if (project.warmth) lines.push(`  ${warmthLine(project)}`);
  if (project.sampleRate) lines.push(`  renders at ${project.sampleRate} Hz`);
  if (project.origin) {
    lines.push(`  from ${project.origin.creation} / ${project.origin.piece}, sent ${project.origin.exportedAt}`);
  }
  if (project.markers.length) {
    lines.push(
      `  markers: ${project.markers.map((x) => `${formatBarBeat(project.meter, x.tick)} "${x.name}"`).join('; ')}`,
    );
  }
  // (people's own words about the song and its tracks, one line each: a line break shows as \n)
  if (project.notes?.trim()) lines.push(`  comments: ${JSON.stringify(project.notes.trim())}`);
  lines.push('Tracks:');
  project.tracks.forEach((t, i) => {
    const notes = t.regions.reduce((n, r) => n + r.notes.length, 0);
    const span = t.regions.length
      ? `bars ${tickToBarBeat(project.meter, Math.min(...t.regions.map((r) => r.start))).bar}–${
          tickToBarBeat(project.meter, Math.max(...t.regions.map((r) => r.start + r.length)) - 1).bar
        }`
      : 'empty';
    const frozen = frozenState(project, t.id);
    const flags = [
      t.inactive && 'inactive (not heard)',
      frozen === 'fresh' && 'frozen (plays its render)',
      frozen === 'stale' && 'frozen, out of date (edited since: plays live until frozen again)',
      frozen === 'missing' && 'frozen, its render missing (plays live)',
      t.stack && `in the stack "${project.stacks?.find((s) => s.id === t.stack)?.name ?? t.stack}"`,
      t.channel.mute && 'muted',
      t.channel.solo && 'solo',
      t.armed && 'armed',
      t.origin?.edited && 'edited here',
      t.origin?.locked && 'locked',
    ].filter(Boolean);
    const what =
      t.kind === 'audio'
        ? `audio track (input ${describeInput(t)}); ${t.regions.length} region(s), ${span}`
        : `${describeInstrument(t.instrument, project)}; ${t.regions.length} region(s), ${notes} notes, ${span}`;
    lines.push(
      `  ${i + 1}. ${t.name} [${t.id}] ${what}; ` +
        `${db(t.channel.volume)}, pan ${Math.round(t.channel.pan * 64)}${flags.length ? `; ${flags.join(', ')}` : ''}`,
    );
    if (t.comment?.trim()) lines.push(`     comments: ${JSON.stringify(t.comment.trim())}`);
    if (t.kind === 'audio') {
      for (const r of t.regions) {
        const a = r.audio;
        if (!a) continue;
        const file = project.files?.find((f) => f.id === a.file);
        const extras = [
          a.offset > 0 && `from ${a.offset.toFixed(2)} s`,
          a.gain !== 0 && db(a.gain),
          a.stretch !== 1 && `stretched ×${a.stretch.toFixed(3)}`,
          a.fadeIn > 0 && `fade in ${a.fadeIn.toFixed(2)} s`,
          a.fadeOut > 0 && `fade out ${a.fadeOut.toFixed(2)} s`,
          a.notes && notesText(a.notes),
          r.muted && 'muted',
        ].filter(Boolean);
        lines.push(
          `     region ${r.id} at ${formatBarBeat(project.meter, r.start)}: "${file?.name ?? a.file}"` +
            `${extras.length ? ` (${extras.join(', ')})` : ''}`,
        );
      }
    }
    const fx = [...t.midiFx, ...t.channel.inserts].map((p) => pluginDef(p.type)?.name ?? p.type);
    if (fx.length) lines.push(`     plugins: ${fx.join(' → ')}`);
    const routing = routingText(project, t.channel);
    if (routing) lines.push(`     ${routing}`);
    const st = t.channel.stage;
    if (st) {
      const bus = (id: string) => project.buses.find((b) => b.id === id)?.name ?? id;
      const seat = (s: typeof st.near) =>
        `depth ${Math.round(s.depth * 100)}%${s.sends.length ? `, ${s.sends.map((x) => `${bus(x.bus)} ${db(x.level)}`).join(', ')}` : ''}`;
      lines.push(
        `     stage: distance ${Math.round(st.distance * 100)}%; near (${seat(st.near)}); far (${seat(st.far)})`,
      );
    }
    if (trackLanes(t).length) {
      const targets = automationTargets(project, t.channel);
      const lanes = trackLanes(t).map(
        (a) =>
          `${targets.find((x) => x.param === a.param)?.name ?? a.param} (${a.points.length} points${a.curve === 'smooth' ? ', smooth' : ''}${a.mode === 'read' ? '' : `, ${a.mode}`})`,
      );
      lines.push(`     automation: ${lanes.join('; ')}`);
    }
  });
  if (project.stacks?.length) {
    lines.push('Stacks (tracks kept together under one header):');
    for (const s of project.stacks) {
      const members = project.tracks.filter((t) => t.stack === s.id).map((t) => t.name);
      const bus = s.bus ? project.buses.find((b) => b.id === s.bus) : undefined;
      lines.push(
        `  ${s.name} [${s.id}]: ${members.join(', ')}; ${bus ? `its header controls the bus ${bus.name} [${bus.id}]` : 'a folder (no bus)'}` +
          (s.volume ? `; level ${db(s.volume)} (added to its tracks' faders)` : ''),
      );
    }
  }
  if (project.midiMap?.length) {
    // (MIDI learn's, kept with the song; the studio's own on each device aren't the song's)
    lines.push("This song's MIDI controls (a controller's knob, fader or button moving a setting):");
    for (const m of project.midiMap) {
      const how = [
        m.min !== undefined || m.max !== undefined
          ? `${Math.round((m.min ?? 0) * 100)}–${Math.round((m.max ?? 1) * 100)}%`
          : '',
        m.invert ? 'inverted' : '',
        m.pickup ? 'pickup' : '',
        m.relative ? `relative (${m.relative === 'twos' ? "two's complement" : 'binary offset'})` : '',
        m.button ?? '',
        m.through ? 'also played' : '',
      ].filter(Boolean);
      lines.push(
        `  ${midiMessageWords(m)} → ${midiTargetWords(project, m) ?? `${m.target} ${m.param} (not in the song now)`}${how.length ? ` (${how.join(', ')})` : ''}`,
      );
    }
  }
  if (project.buses.length) {
    const roles = busRoles(project);
    lines.push("Buses, in the mixer's order (a group plays what's routed into it, a return only takes sends):");
    for (const b of shownBuses(project)) {
      const c = b.channel;
      const fx = c.inserts.map((p) => pluginDef(p.type)?.name ?? p.type);
      const fader = [db(c.volume), c.pan && `pan ${Math.round(c.pan * 64)}`, c.mute && 'muted'].filter(Boolean);
      const routing = routingText(project, c);
      lines.push(
        `  ${b.name} [${b.id}] ${roles.get(b.id)}: ${fader.join(', ')}${fx.length ? `; ${fx.join(' → ')}` : ''}${routing ? `; ${routing}` : ''}`,
      );
    }
  }
  const out = project.master;
  const fx = out.inserts.map((p) => `${pluginDef(p.type)?.name ?? p.type}${p.bypass ? ' (off)' : ''}`);
  const fader = [db(out.volume), out.pan && `pan ${Math.round(out.pan * 64)}`, out.mute && 'muted'].filter(Boolean);
  lines.push(
    `Stereo Out (the master): ${fader.join(', ')}${fx.length ? `; ${fx.join(' → ')}` : ''}` +
      (out.automation?.length ? `; automation: ${out.automation.map((a) => a.param).join(', ')}` : ''),
  );
  return lines.join('\n');
}

/** Console Warmth's line: its settings, and the tracks, buses and Stereo Out that take it otherwise than usual. */
function warmthLine(project: Project): string {
  const w = project.warmth;
  if (!w || w.off) return `Console Warmth off${w ? ` (set to ${warmthText({ ...w, off: false })})` : ''}`;
  const place = (p: string) => (p === 'off' ? 'off' : `${p} its plugins`);
  const tracks = project.tracks
    .filter((t) => warmthPlace(t.channel, 'track') !== 'after')
    .map((t) => `${t.name} (${place(warmthPlace(t.channel, 'track'))})`);
  const buses = project.buses
    .filter((b) => warmthPlace(b.channel, 'bus') !== 'off')
    .map((b) => `${b.name} (${place(warmthPlace(b.channel, 'bus'))})`);
  const master = warmthPlace(project.master, 'master');
  return (
    `Console Warmth ${warmthText(w)}: on every track after its plugins` +
    (tracks.length ? `, but ${tracks.join(', ')}` : '') +
    (buses.length ? `; on the bus${buses.length > 1 ? 'es' : ''} ${buses.join(', ')}` : '; on no bus') +
    (master !== 'off' ? `; on Stereo Out (${place(master)})` : '')
  );
}

export interface NoteListOptions {
  from?: number;
  to?: number;
  middleC?: MiddleC;
}

/** A track's notes in order, one per line: position, name (MIDI number), length in ticks, velocity. */
export function describeNotes(project: Project, track: Track, options: NoteListOptions = {}): string {
  const { from = 0, to = Number.POSITIVE_INFINITY, middleC = 'C4' } = options;
  const all: { at: number; n: Note; region: string }[] = [];
  for (const r of track.regions) {
    for (const n of r.notes) {
      const at = r.start + n.t;
      if (at >= from && at < to) all.push({ at, n, region: r.id });
    }
  }
  all.sort((a, b) => a.at - b.at || a.n.p - b.n.p);
  const lines = [
    `${track.name} [${track.id}]: ${all.length} notes (positions bar.beat.sixteenth.tick; 960 ticks = a quarter)`,
  ];
  let bar = -1;
  for (const { at, n, region } of all) {
    const pos = tickToBarBeat(project.meter, at);
    if (pos.bar !== bar) {
      bar = pos.bar;
      const m = meterAt(project.meter, at);
      lines.push(`bar ${bar} (${m.num}/${m.den})`);
    }
    const art = n.art ? ` art=${n.art}` : '';
    lines.push(
      `  ${pos.bar}.${pos.beat}.${pos.div}.${pos.tick}  ${noteName(n.p, middleC)} (${n.p})  len ${n.d}  vel ${Math.round(n.v)}${art}  [${region}]`,
    );
  }
  return lines.join('\n');
}
