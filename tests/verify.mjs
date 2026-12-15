import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  PASS  ${name}`);
}

// ---------- 1. index.html checks ----------
console.log('\n[1] index.html checks');
const html = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');

test('no duplicate id attributes in index.html', () => {
  const ids = [];
  const dupes = [];
  const seen = new Set();
  for (const m of html.matchAll(/\bid="([^"]+)"/g)) {
    const id = m[1];
    ids.push(id);
    if (seen.has(id)) dupes.push(id);
    seen.add(id);
  }
  assert.deepEqual(dupes, [], `Duplicate IDs found: ${dupes.join(', ')}`);
  assert.ok(seen.has('metaAlertBox'), 'metaAlertBox should exist');
  assert.ok(seen.has('importAlertBox'), 'importAlertBox should exist');
  assert.ok(seen.has('btnRetrySubmitUpload'), 'btnRetrySubmitUpload should exist');
  assert.ok(!seen.has('studentDetailModal'), 'dead studentDetailModal should be removed');
});

test('styles.css and app.js share the same cache-busting version', () => {
  const cssMatch = html.match(/styles\.css\?v=([0-9_]+)/);
  const jsMatch = html.match(/app\.js\?v=([0-9_]+)/);
  assert.ok(cssMatch, 'styles.css version missing');
  assert.ok(jsMatch, 'app.js version missing');
  assert.equal(jsMatch[1], cssMatch[1], `Version mismatch: css=${cssMatch[1]}, js=${jsMatch[1]}`);
});

// ---------- 2. app.js checks ----------
console.log('\n[2] app.js checks');
const appSrc = fs.readFileSync(path.join(rootDir, 'app.js'), 'utf8');

function loadAppSandbox() {
  const storage = new Map();
  const noop = () => {};
  const fakeEl = () => ({
    classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
    addEventListener: noop,
    querySelector: () => null,
    querySelectorAll: () => [],
    appendChild: noop,
    style: {},
    value: '',
    textContent: '',
    innerHTML: ''
  });
  const ctx = {
    console,
    Date,
    Math,
    JSON,
    Set,
    Map,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    Promise,
    Error,
    URLSearchParams,
    encodeURIComponent,
    decodeURIComponent,
    setTimeout: () => 0,
    clearTimeout: noop,
    setInterval: () => 0,
    clearInterval: noop,
    alert: noop,
    confirm: () => true,
    prompt: () => null,
    localStorage: {
      getItem: k => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: k => storage.delete(k)
    },
    window: {
      location: { origin: 'https://example.test', pathname: '/index.html', search: '', protocol: 'https:' },
      addEventListener: noop,
      scrollTo: noop,
      crypto: crypto.webcrypto
    },
    document: {
      body: fakeEl(),
      documentElement: {},
      addEventListener: noop,
      getElementById: () => fakeEl(),
      querySelector: () => fakeEl(),
      querySelectorAll: () => [],
      createElement: () => fakeEl()
    }
  };
  ctx.crypto = crypto.webcrypto;
  vm.createContext(ctx);
  vm.runInContext(appSrc, ctx, { filename: 'app.js' });
  return ctx;
}

const app = loadAppSandbox();

test('app.js parses cleanly and removes dead functions', () => {
  assert.equal(typeof app.evaluateQuestionCorrectness, 'function');
  assert.equal(typeof app.sha256Fallback, 'undefined');
  assert.equal(typeof app.buildScoreEmailHtmlClient, 'undefined');
  assert.equal(typeof app.viewStudentDetail, 'undefined');
  assert.equal(typeof app.handleGasCloudIconClick, 'undefined');
  assert.equal(typeof app.handleResetExaminerPin, 'undefined');
});

test('app.js single & multiple-choice grading handles all/any/empty edge cases', () => {
  assert.equal(app.normalizeAnswerString(' c, a , A '), 'AC');
  assert.equal(app.evaluateQuestionCorrectness({ answer: 'B' }, 'b'), true);
  assert.equal(app.evaluateQuestionCorrectness({ answer: 'B' }, 'A'), false);
  assert.equal(app.evaluateQuestionCorrectness({ answer: 'B' }, '未作答'), false);
  assert.equal(app.evaluateQuestionCorrectness({ answer: 'AC', isMultiple: true, multiScoreRule: 'all' }, 'CA'), true);
  assert.equal(app.evaluateQuestionCorrectness({ answer: 'AC', isMultiple: true, multiScoreRule: 'all' }, 'A'), false);
  assert.equal(app.evaluateQuestionCorrectness({ answer: 'AC', isMultiple: true, multiScoreRule: 'any' }, 'C'), true);
  assert.equal(app.evaluateQuestionCorrectness({ answer: 'AC', isMultiple: true, multiScoreRule: 'any' }, 'BD'), false);
});

test('app.js parseOptionsString parses common option formats', () => {
  const opts = app.parseOptionsString('(A) Alpha\nB. Beta\n（C）Gamma\nDelta');
  assert.deepEqual(
    JSON.parse(JSON.stringify(opts)),
    [
      { key: 'A', text: 'Alpha' },
      { key: 'B', text: 'Beta' },
      { key: 'C', text: 'Gamma' },
      { key: 'D', text: 'Delta' }
    ]
  );
});

test('app.js calculateQuestionErrorStatsForList tallies individual letters on multiple-choice questions', () => {
  const qs = [{ id: 1, question: 'Multi', answer: 'AC', isMultiple: true, options: [{ key: 'A', text: '1' }, { key: 'B', text: '2' }, { key: 'C', text: '3' }] }];
  const subs = [
    { answerDetails: { 1: { selected: 'AC', isCorrect: true } } },
    { answerDetails: { 1: { selected: 'AB', isCorrect: false } } },
    { answerDetails: { 1: { selected: '未作答', isCorrect: false } } }
  ];
  const stats = app.calculateQuestionErrorStatsForList(qs, subs);
  assert.equal(stats[0].optionSelectionCounts.A, 2);
  assert.equal(stats[0].optionSelectionCounts.B, 1);
  assert.equal(stats[0].optionSelectionCounts.C, 1);
  assert.equal(stats[0].optionSelectionCounts['未作答'], 1);
});

test('app.js sanitizeExcelCell escapes spreadsheet formula prefixes', () => {
  assert.equal(app.sanitizeExcelCell('=CMD()'), "'=CMD()");
  assert.equal(app.sanitizeExcelCell('+1+1'), "'+1+1");
  assert.equal(app.sanitizeExcelCell('-2'), "'-2");
  assert.equal(app.sanitizeExcelCell('@SUM'), "'@SUM");
  assert.equal(app.sanitizeExcelCell(95.5), 95.5);
  assert.equal(app.sanitizeExcelCell('王小明'), '王小明');
});

test('app.js normalizeDateForInput normalizes ISO, slash, and Excel serial dates', () => {
  assert.equal(app.normalizeDateForInput('2026/12/5'), '2026-12-05');
  assert.equal(app.normalizeDateForInput('2026-12-15'), '2026-12-15');
  assert.equal(app.normalizeDateForInput(46000), '2025-12-09');
});

// ---------- 3. gas/Code.gs checks (local only; skipped if gas/ is not present) ----------
const gasPath = path.join(rootDir, 'gas', 'Code.gs');
if (fs.existsSync(gasPath)) {
  console.log('\n[3] gas/Code.gs backend checks');
  const gasSrc = fs.readFileSync(gasPath, 'utf8');

  function createMockSheet(name) {
    let grid = [];
    let clearCalls = 0;
    const ensureDims = (r, c) => {
      while (grid.length < r) grid.push([]);
      for (let i = 0; i < grid.length; i++) {
        while (grid[i].length < c) grid[i].push('');
      }
    };
    return {
      name,
      getClearCalls: () => clearCalls,
      resetClearCalls: () => { clearCalls = 0; },
      getLastRow: () => {
        for (let r = grid.length - 1; r >= 0; r--) {
          if (grid[r].some(v => v !== '' && v !== null && v !== undefined)) return r + 1;
        }
        return 0;
      },
      getLastColumn: () => grid.reduce((m, row) => Math.max(m, row.length), 0),
      getMaxRows: () => Math.max(grid.length, 100),
      getMaxColumns: () => Math.max(grid.reduce((m, row) => Math.max(m, row.length), 0), 20),
      insertRowsAfter: () => {},
      insertColumnsAfter: () => {},
      clearContents: () => { clearCalls++; grid = []; },
      appendRow: row => {
        const nextRow = grid.length;
        ensureDims(nextRow + 1, row.length);
        for (let c = 0; c < row.length; c++) grid[nextRow][c] = row[c];
      },
      getDataRange: () => ({
        getValues: () => grid.map(r => r.slice())
      }),
      getRange: (r1, c1, numRows, numCols) => {
        if (typeof r1 === 'string') {
          const [start, end] = r1.split(':');
          const parseRef = ref => {
            const m = ref.match(/^([A-Z]+)(\d+)$/);
            return { col: m[1].charCodeAt(0) - 64, row: Number(m[2]) };
          };
          const s = parseRef(start);
          const e = end ? parseRef(end) : s;
          r1 = s.row;
          c1 = s.col;
          numRows = e.row - s.row + 1;
          numCols = e.col - s.col + 1;
        }
        numRows = numRows || 1;
        numCols = numCols || 1;
        return {
          getValues: () => {
            const out = [];
            for (let r = 0; r < numRows; r++) {
              const row = [];
              for (let c = 0; c < numCols; c++) {
                row.push((grid[r1 - 1 + r] && grid[r1 - 1 + r][c1 - 1 + c] !== undefined) ? grid[r1 - 1 + r][c1 - 1 + c] : '');
              }
              out.push(row);
            }
            return out;
          },
          setValues: vals => {
            ensureDims(r1 - 1 + vals.length, c1 - 1 + (vals[0] ? vals[0].length : 0));
            for (let r = 0; r < vals.length; r++) {
              for (let c = 0; c < vals[r].length; c++) {
                grid[r1 - 1 + r][c1 - 1 + c] = vals[r][c];
              }
            }
          },
          setValue: val => {
            ensureDims(r1, c1);
            grid[r1 - 1][c1 - 1] = val;
          },
          clearContent: () => {
            clearCalls++;
            for (let r = 0; r < numRows; r++) {
              for (let c = 0; c < numCols; c++) {
                if (grid[r1 - 1 + r]) grid[r1 - 1 + r][c1 - 1 + c] = '';
              }
            }
          },
          setBackground: () => ({ setFontWeight: () => {} }),
          setWrap: () => {}
        };
      }
    };
  }

  function loadGasSandbox(opts = {}) {
    const sheets = new Map();
    const cacheMap = new Map();
    const propsMap = new Map(Object.entries({
      USER_PASSWORD_PEPPER: 'TEST_PEPPER',
      TURNSTILE_SECRET_KEY: 'TEST_SECRET'
    }));
    let lockHeld = false;
    const sentEmails = [];
    const mailLockStates = [];

    const ctx = {
      console,
      Logger: { log: () => {} },
      Date,
      Math,
      JSON,
      Set,
      Array,
      Object,
      String,
      Number,
      Boolean,
      RegExp,
      Error,
      Session: { getScriptTimeZone: () => 'GMT+8' },
      PropertiesService: {
        getScriptProperties: () => ({
          getProperties: () => Object.fromEntries(propsMap),
          getProperty: k => (propsMap.has(k) ? propsMap.get(k) : null),
          setProperties: obj => Object.entries(obj).forEach(([k, v]) => propsMap.set(k, String(v)))
        })
      },
      CacheService: {
        getScriptCache: () => ({
          get: k => (cacheMap.has(k) ? cacheMap.get(k) : null),
          put: (k, v) => {
            if (String(v).length > 100000) throw new Error('Cache value exceeds 100KB');
            cacheMap.set(k, String(v));
          },
          remove: k => cacheMap.delete(k)
        })
      },
      LockService: {
        getScriptLock: () => ({
          tryLock: () => {
            if (lockHeld) return false;
            lockHeld = true;
            return true;
          },
          releaseLock: () => { lockHeld = false; }
        })
      },
      SpreadsheetApp: {
        getActiveSpreadsheet: () => ({
          getSheetByName: name => sheets.get(name) || null,
          insertSheet: name => {
            const s = createMockSheet(name);
            sheets.set(name, s);
            return s;
          }
        })
      },
      UrlFetchApp: {
        fetch: () => ({
          getResponseCode: () => 200,
          getContentText: () => JSON.stringify({ success: true })
        })
      },
      MailApp: {
        sendEmail: arg => {
          mailLockStates.push(lockHeld);
          if (opts.failOnEmail && opts.failOnEmail(arg)) {
            throw new Error('Quota exceeded');
          }
          sentEmails.push(arg);
        }
      },
      ContentService: {
        MimeType: { JSON: 'application/json' },
        createTextOutput: str => ({
          _text: str,
          setMimeType() { return this; },
          getContent() { return this._text; }
        })
      },
      Utilities: {
        DigestAlgorithm: { SHA_256: 'sha256' },
        Charset: { UTF_8: 'utf8' },
        getUuid: () => crypto.randomUUID(),
        computeDigest: (_alg, input) => {
          const buf = Array.isArray(input)
            ? Buffer.from(input.map(b => b & 0xff))
            : Buffer.from(String(input), 'utf8');
          return Array.from(crypto.createHash('sha256').update(buf).digest());
        },
        formatDate: () => '2026-12-15 23:30:00'
      }
    };

    vm.createContext(ctx);
    vm.runInContext(gasSrc, ctx, { filename: 'gas/Code.gs' });
    return { ctx, sheets, cacheMap, sentEmails, mailLockStates, isLockHeld: () => lockHeld };
  }

  const parseResp = out => JSON.parse(out.getContent());

  test('Code.gs grading matches app.js across all cases', () => {
    const { ctx } = loadGasSandbox();
    const cases = [
      [{ answer: 'B' }, 'b'],
      [{ answer: 'B' }, 'A'],
      [{ answer: 'B' }, '未作答'],
      [{ answer: 'AC', isMultiple: true, multiScoreRule: 'all' }, 'CA'],
      [{ answer: 'AC', isMultiple: true, multiScoreRule: 'all' }, 'A'],
      [{ answer: 'AC', isMultiple: true, multiScoreRule: 'any' }, 'C'],
      [{ answer: 'AC', isMultiple: true, multiScoreRule: 'any' }, 'BD']
    ];
    for (const [q, sel] of cases) {
      assert.equal(ctx.evaluateQuestionCorrectnessGas(q, sel), app.evaluateQuestionCorrectness(q, sel));
    }
  });

  test('Code.gs sanitize/unsanitize round-trips formulas and preserves leading apostrophes', () => {
    const { ctx } = loadGasSandbox();
    assert.equal(ctx.unsanitizeSheetCellGas(ctx.sanitizeSheetCellGas('=1+1')), '=1+1');
    assert.equal(ctx.unsanitizeSheetCellGas(ctx.sanitizeSheetCellGas("'O'Brien")), "'O'Brien");
  });

  test('Item 1 & 3: saveCloudState writes atomically (no clearContent) and caches tiny status', () => {
    const { ctx, sheets, cacheMap } = loadGasSandbox();
    const { stateSheet } = ctx.ensureSheetsInitialized();
    stateSheet.resetClearCalls();
    ctx.saveCloudState({
      examData: {
        id: 'ex1',
        title: 'Test',
        durationMinutes: 30,
        isExamOpen: true,
        activeExamToken: { token: 'tk_abc', expiresAt: Date.now() + 600000 },
        questions: [{ id: 1, question: 'Q1', answer: 'A', options: [{ key: 'A', text: 'a' }] }]
      },
      submissions: [],
      historySessions: [{ id: 'h1', blob: 'x'.repeat(120000) }],
      examLibrary: null
    }, { skipLibrary: true });

    assert.equal(stateSheet.getClearCalls(), 0, 'saveCloudState must not call clearContent');
    const cached = cacheMap.get('EXAM_STATUS_LIGHT_V2');
    assert.ok(cached && cached.length < 1024, 'light status cache must be tiny (<1KB) even with >100KB history');
    const light = ctx.readExamStatusLight();
    assert.equal(light.isExamOpen, true);
    assert.equal(light.activeExamToken.token, 'tk_abc');
  });

  test('Item 2: syncExamLibrarySheet round-trips >65,000 char exam without truncation', () => {
    const { ctx } = loadGasSandbox();
    const { librarySheet } = ctx.ensureSheetsInitialized();
    const bigQuestions = Array.from({ length: 150 }, (_, i) => ({
      id: i + 1,
      question: `第 ${i + 1} 題：` + '這是一段很長的模擬考題敘述文字用來測試超過五萬字元上限的分塊寫入與讀取功能。'.repeat(5),
      options: [
        { key: 'A', text: '選項一詳細內容說明文字'.repeat(3) },
        { key: 'B', text: '選項二詳細內容說明文字'.repeat(3) },
        { key: 'C', text: '選項三詳細內容說明文字'.repeat(3) },
        { key: 'D', text: '選項四詳細內容說明文字'.repeat(3) }
      ],
      answer: 'A'
    }));
    const rawLen = JSON.stringify(bigQuestions).length;
    assert.ok(rawLen > 65000, `expected >65000 chars, got ${rawLen}`);
    ctx.syncExamLibrarySheet(librarySheet, [{
      id: 'big_exam',
      title: '大型試卷',
      examDate: '2026-12-15',
      durationMinutes: 60,
      questions: bigQuestions,
      ownerId: 'u1',
      ownerName: '王考官',
      ownerOrg: '測試單位'
    }]);
    const loaded = ctx.loadExamLibraryFromSheet(librarySheet);
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0].questions.length, 150);
    assert.equal(loaded[0].questions[149].id, 150);
  });

  test('Item 8 & 13: checkEmail is fail-closed without token; doGet(getExamState) does 1-trip check without answers', () => {
    const { ctx } = loadGasSandbox();
    ctx.saveCloudState({
      examData: {
        id: 'ex1',
        title: 'Test',
        durationMinutes: 30,
        isExamOpen: true,
        activeExamToken: null,
        questions: [{ id: 1, question: 'Q1', answer: 'A', options: [{ key: 'A', text: 'a' }] }]
      },
      submissions: [{ studentName: '張三', studentEmail: 'a@b.com' }],
      historySessions: [],
      examLibrary: null
    }, { skipLibrary: true });

    const noTokRes = parseResp(ctx.doGet({ parameter: { action: 'checkEmail', email: 'a@b.com', name: '張三', token: '' } }));
    assert.equal(noTokRes.status, 'token_invalid');

    const validTok = 'tk_valid123';
    ctx.saveCloudState({
      examData: {
        id: 'ex1',
        title: 'Test',
        durationMinutes: 30,
        isExamOpen: true,
        activeExamToken: { token: validTok, expiresAt: Date.now() + 600000 },
        questions: [{ id: 1, question: 'Q1', answer: 'A', options: [{ key: 'A', text: 'a' }] }]
      },
      submissions: [{ studentName: '張三', studentEmail: 'a@b.com' }],
      historySessions: [],
      examLibrary: null
    }, { skipLibrary: true });

    const combined = parseResp(ctx.doGet({
      parameter: { action: 'getExamState', examToken: validTok, email: 'a@b.com', name: '李四' }
    }));
    assert.equal(combined.status, 'success');
    assert.equal(combined.tokenStatus, 'valid');
    assert.equal(combined.examData.questions.length, 1);
    assert.equal(combined.examData.questions[0].answer, undefined, 'answers must be stripped');
    assert.equal(combined.duplicateCheck.exists, true);
    assert.equal(combined.duplicateCheck.duplicateBy, 'email');
  });

  test('Item 4, 9 & 11: password spaces work, deleteSubmission preserves concurrent subs, sendScoreEmails runs lock-free & persists partial progress', () => {
    let mailCall = 0;
    const { ctx, mailLockStates, sentEmails } = loadGasSandbox({
      failOnEmail: () => (++mailCall === 2)
    });

    const post = body => parseResp(ctx.doPost({ postData: { contents: JSON.stringify(body) } }));

    // Item 11: register & login with trailing-space password
    const reg = post({
      action: 'registerExaminer',
      displayName: '測試考官',
      birthDate: '1990-01-01',
      organization: '測試單位',
      username: 'tester01',
      email: 'tester@example.com',
      password: 'Abcd1234 ',
      turnstileToken: 'ok',
      clientId: 'cid_test'
    });
    assert.equal(reg.status, 'success');
    const users = ctx.loadUsersFromSheet();
    users[0].status = 'active';
    users[0].role = 'admin';
    ctx.saveUsersToSheet(users);

    const login = post({
      action: 'verifyExaminer',
      username: 'tester01',
      password: 'Abcd1234 ',
      turnstileToken: 'ok',
      clientId: 'cid_test'
    });
    assert.equal(login.status, 'success');
    const sessToken = login.sessionToken;

    const pwChg = post({
      action: 'updateOwnPassword',
      sessionToken: sessToken,
      currentPassword: 'Abcd1234 ',
      newPassword: 'Xyz98765 ',
      clientId: 'cid_test'
    });
    assert.equal(pwChg.status, 'success');
    const sessToken2 = pwChg.sessionToken;

    // Seed exam + 2 submissions
    const tok = 'tk_exam_live';
    ctx.saveCloudState({
      examData: {
        id: 'ex1',
        title: 'Live Exam',
        durationMinutes: 30,
        isExamOpen: true,
        ownerId: users[0].userId,
        startedByUserId: users[0].userId,
        activeExamToken: { token: tok, expiresAt: Date.now() + 600000 },
        questions: [{ id: 1, question: 'Q1', answer: 'A', options: [{ key: 'A', text: 'a' }] }]
      },
      submissions: [],
      historySessions: [],
      examLibrary: []
    });

    const s1 = post({ action: 'submitExam', examToken: tok, record: { studentName: '甲生', studentEmail: 's1@example.com', answers: { 1: 'A' }, timeSpentSeconds: 10 } });
    const s2 = post({ action: 'submitExam', examToken: tok, record: { studentName: '乙生', studentEmail: 's2@example.com', answers: { 1: 'B' }, timeSpentSeconds: 10 } });
    assert.equal(s1.status, 'success');
    assert.equal(s2.status, 'success');

    // Item 9: sendScoreEmails runs outside lock and persists emailSentAt for s1 even when s2 fails
    const emailRes = post({
      action: 'sendScoreEmails',
      sessionToken: sessToken2,
      sessionId: 'CURRENT',
      recipients: [{ id: s1.submissionId }, { id: s2.submissionId }]
    });
    assert.equal(emailRes.status, 'success');
    assert.equal(emailRes.sentCount, 1);
    assert.equal(sentEmails.length, 1);
    assert.deepEqual(mailLockStates, [false, false], 'ScriptLock must NOT be held during MailApp.sendEmail');
    const afterEmailState = ctx.loadCloudState({ skipLibrary: true });
    const rec1 = afterEmailState.submissions.find(s => s.id === s1.submissionId);
    const rec2 = afterEmailState.submissions.find(s => s.id === s2.submissionId);
    assert.ok(rec1.emailSentAt, 'successful email #1 must persist emailSentAt');
    assert.equal(rec2.emailSentAt, '', 'failed email #2 must remain unsent');

    // Item 4: deleteSubmission removes only s1 and preserves s2
    const delRes = post({
      action: 'deleteSubmission',
      sessionToken: sessToken2,
      sessionId: 'CURRENT',
      subId: s1.submissionId
    });
    assert.equal(delRes.status, 'success');
    assert.equal(delRes.submissions.length, 1);
    assert.equal(delRes.submissions[0].id, s2.submissionId);
  });
} else {
  console.log('\n[3] gas/Code.gs not present (public repo checkout); backend checks skipped.');
}

console.log(`\nAll ${passed} checks passed!`);
