import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { displayRankedFiles, driveCoverage, preRankCandidates, uffsExecutable } from '../find-files.js';

test('finds WinGet UFFS without an alias or refreshed PATH', () => {
  const original = process.env.LOCALAPPDATA;
  const local = mkdtempSync(join(tmpdir(), 'harness-uffs-'));
  const executable = join(local, 'Microsoft', 'WinGet', 'Packages', 'SkyLLC.UFFS_Microsoft.Winget.Source_8wekyb3d8bbwe', 'uffs-windows-x64', 'uffs.exe');
  try {
    process.env.LOCALAPPDATA = local;
    mkdirSync(dirname(executable), { recursive: true });
    writeFileSync(executable, '');
    assert.equal(uffsExecutable(), executable);
  } finally {
    if (original === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = original;
    rmSync(local, { recursive: true, force: true });
  }
});

test('reports whether an empty search is backed by an index on the requested drive', () => {
  const drives = [{ letter: 'C', source: 'live', tier: 'warm', records: 42 },
    { letter: 'E', loading: true }];
  assert.deepEqual(driveCoverage('c', drives),
    { drive: 'C', state: 'indexed', source: 'live', tier: 'warm', records: 42 });
  assert.deepEqual(driveCoverage('D', drives), { drive: 'D', state: 'uncovered' });
  assert.deepEqual(driveCoverage('D', undefined), { drive: 'D', state: 'unknown' });
  assert.equal(driveCoverage('E', drives).state, 'loading');
});

test('pre-ranks matching project folders ahead of driver and temp noise before Jev ranking', () => {
  const rows = [
    { path: 'C:\\Windows\\System32\\DriverStore\\FileRepository\\foo\\Dell_Nexus_0316', name: 'Dell_Nexus_0316', size: null, isDirectory: true, treeSize: null },
    { path: 'C:\\Users\\Admin\\AppData\\Local\\Temp\\nexus-cache', name: 'nexus-cache', size: null, isDirectory: true, treeSize: null },
    { path: 'C:\\Users\\Admin\\Documents\\Nexus Harness', name: 'Nexus Harness', size: null, isDirectory: true, treeSize: null },
    { path: 'C:\\Program Files\\Android\\device-art\\galaxy_nexus', name: 'galaxy_nexus', size: null, isDirectory: true, treeSize: null },
  ];
  const ranked = preRankCandidates(rows, '*nexus*', 'nexus harness source code repository git');
  assert.equal(ranked[0]?.path, 'C:\\Users\\Admin\\Documents\\Nexus Harness');
  assert.equal(ranked.at(-1)?.path, 'C:\\Windows\\System32\\DriverStore\\FileRepository\\foo\\Dell_Nexus_0316');
});

test('semantic ranking indexes refer to displayed matches and uncertainty keeps local order', () => {
  const rows = ['first', 'second', 'best'].map(name => ({
    path: 'C:/fixture/' + name, name, size: 1, isDirectory: false, treeSize: 1,
  }));
  const evidence = { model: 'fixture', fit: 0.9, probability: 0.9,
    ranking: [{ index: 2, probability: 0.9 }, { index: 0, probability: 0.06 }, { index: 1, probability: 0.04 }] };
  const ranked = displayRankedFiles(rows, 1, { ...evidence, status: 'ranked' });
  assert.deepEqual(ranked.matches, [rows[2]]);
  assert.deepEqual(ranked.semantic.ranking, [{ index: 0, probability: 0.9 }]);
  const uncertain = displayRankedFiles(rows, 2, { ...evidence, status: 'uncertain', fit: 0.5 });
  assert.deepEqual(uncertain.matches, rows.slice(0, 2));
  assert.deepEqual(uncertain.semantic.ranking, [{ index: 0, probability: 0.06 }, { index: 1, probability: 0.04 }]);
});
