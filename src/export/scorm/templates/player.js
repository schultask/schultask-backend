/*
 * Standalone SCORM 1.2 course player. Vanilla JS, no build step, no network
 * dependency beyond the files shipped in this same zip — a SCORM package
 * has to work fully offline inside whatever iframe/sandbox the host LMS
 * puts it in.
 *
 * Reads course content from window.COURSE_DATA (generated per export by
 * the backend's ExportService — see schultask-backend/src/export). Reports
 * one aggregate cmi.core.lesson_status/score.raw to the host LMS, and keeps
 * the learner's progress in cmi.suspend_data, via the vendored pipwerks
 * wrapper (scorm-api-wrapper.js), which no-ops safely when no SCORM API is
 * present in the window/frame ancestry. So opening this file directly in a
 * browser, with no LMS at all, still works, but keeps no progress after the
 * page closes. Nothing is kept in the browser, because the next person to use
 * it would get it.
 *
 * Note on the embedded quiz answer key: this is an offline, client-only
 * package with no server to score against, so correctOptionId/
 * correctOptionIds necessarily ship in course-data.js alongside the
 * questions. That's inherent to every exported SCORM/H5P quiz format, not
 * specific to this implementation — the in-app builder and player keep the
 * answer key server-side (see assignments.service.ts); only the exported,
 * offline copy embeds it.
 */
(function () {
  "use strict";

  var SCORM = window.pipwerks ? window.pipwerks.SCORM : null;
  if (SCORM) {
    // The wrapper's own console logging is noisy by default; the package
    // should stay quiet unless something actually goes wrong.
    window.pipwerks.debug.isActive = false;
    SCORM.init();
  }

  var COURSE = window.COURSE_DATA || { title: "Course", modules: [] };
  var activeLessonId = null;
  // Failed quizzes the learner opened again. The old result counts until the new one is sent.
  var retrying = {};

  var allLessons = [];
  COURSE.modules.forEach(function (m) {
    (m.lessons || []).forEach(function (l) {
      allLessons.push(l);
    });
  });

  // Every lesson, acknowledgement and quiz, in course order. Saved progress refers to them by position.
  var allAcks = [];
  var allQuizzes = [];
  allLessons.forEach(function (lesson) {
    (lesson.blocks || []).forEach(function (block) {
      var item = { lessonId: lesson.id, block: block };
      if (block.type === "acknowledgement") allAcks.push(item);
      if (block.type === "quiz" && (block.questions || []).length > 0) allQuizzes.push(item);
    });
  });
  var gradedQuizzes = allQuizzes.filter(function (item) {
    return item.block.questions.some(isGraded);
  });

  // Changes when a lesson, acknowledgement or quiz is added, removed or moved. Progress saved
  // for another version of the course would land on the wrong items, so it is dropped.
  var courseKey = hash(
    [allLessons, allAcks, allQuizzes]
      .map(function (list) {
        return list.map(function (x) { return x.block ? x.block.id : x.id; }).join(",");
      })
      .join(";")
  );

  function hash(value) {
    var h = 5381;
    for (var i = 0; i < value.length; i++) h = ((h * 33) ^ value.charCodeAt(i)) >>> 0;
    return h.toString(36);
  }

  function passMark(block) {
    return typeof block.passingScorePct === "number" ? block.passingScorePct : 0;
  }

  function outcomesOf(block) {
    var outcomes = [];
    block.questions.forEach(function (q) {
      (q.options || []).forEach(function (o) {
        var outcome = o.outcome ? String(o.outcome).trim() : "";
        if (outcome && outcomes.indexOf(outcome) < 0) outcomes.push(outcome);
      });
    });
    return outcomes;
  }

  function stateOf(lessonId) {
    var entry = (completed[lessonId] = completed[lessonId] || {});
    entry.blocks = entry.blocks || {};
    entry.acks = entry.acks || {};
    return entry;
  }

  function isDone(lesson) {
    return !!(completed[lesson.id] && completed[lesson.id].done);
  }

  function resultOf(item) {
    return completed[item.lessonId] && completed[item.lessonId].blocks && completed[item.lessonId].blocks[item.block.id];
  }

  // cmi.suspend_data holds 4096 characters, too few for the ids of a large course, so it is
  // written by position: d = lessons done, a = statements confirmed, q = [score, tries, outcome].
  function encodeProgress() {
    function bit(yes) { return yes ? "1" : "0"; }
    return JSON.stringify({
      k: courseKey,
      d: allLessons.map(function (l) { return bit(isDone(l)); }).join(""),
      a: allAcks.map(function (item) {
        var state = completed[item.lessonId];
        return bit(state && state.acks && state.acks[item.block.id]);
      }).join(""),
      q: allQuizzes.map(function (item) {
        var r = resultOf(item);
        if (!r) return 0;
        var outcome = outcomesOf(item.block).indexOf(r.outcome);
        return outcome < 0 ? [r.scorePct, r.tries] : [r.scorePct, r.tries, outcome];
      }),
    });
  }

  function loadProgress() {
    var saved = null;
    try {
      saved = JSON.parse(SCORM ? SCORM.get("cmi.suspend_data") : "null");
    } catch (e) {
      /* nothing saved yet */
    }
    if (!saved || saved.k !== courseKey) return;
    allLessons.forEach(function (l, i) {
      if (saved.d[i] === "1") stateOf(l.id).done = true;
    });
    allAcks.forEach(function (item, i) {
      if (saved.a[i] === "1") stateOf(item.lessonId).acks[item.block.id] = true;
    });
    allQuizzes.forEach(function (item, i) {
      var r = saved.q[i];
      if (!r) return;
      stateOf(item.lessonId).blocks[item.block.id] = {
        scorePct: r[0],
        tries: r[1],
        passed: r[0] >= passMark(item.block),
        outcome: r.length > 2 ? outcomesOf(item.block)[r[2]] : null,
      };
    });
  }

  // The LMS status for this progress. Every lesson must be done, and then the pass marks decide.
  function courseStatus() {
    if (allLessons.length === 0 || !allLessons.every(isDone)) return "incomplete";
    if (gradedQuizzes.length === 0) return "completed";
    var passed = gradedQuizzes.every(function (item) {
      var r = resultOf(item);
      return !!r && r.passed;
    });
    return passed ? "passed" : "failed";
  }

  // Runs after every change, so the LMS is up to date however the course is closed.
  function saveProgress() {
    if (!SCORM) return;
    SCORM.set("cmi.suspend_data", encodeProgress());
    var status = courseStatus();
    // A pass the LMS already holds is not taken back, for example when it returns no suspend_data.
    if (!passedBefore || status === successStatus) {
      SCORM.set("cmi.core.lesson_status", status);
      if (status !== "incomplete" && gradedQuizzes.length > 0) {
        var total = gradedQuizzes.reduce(function (sum, item) {
          var r = resultOf(item);
          return sum + (r ? r.scorePct : 0);
        }, 0);
        SCORM.set("cmi.core.score.min", "0");
        SCORM.set("cmi.core.score.max", "100");
        SCORM.set("cmi.core.score.raw", String(Math.round(total / gradedQuizzes.length)));
      }
    }
    SCORM.save();
  }

  var successStatus = gradedQuizzes.length > 0 ? "passed" : "completed";
  var passedBefore = !!SCORM && SCORM.get("cmi.core.lesson_status") === successStatus;
  var completed = {};
  loadProgress();

  function escapeHtml(str) {
    var div = document.createElement("div");
    div.textContent = str == null ? "" : String(str);
    return div.innerHTML;
  }

  function sanitize(html) {
    if (window.DOMPurify) return window.DOMPurify.sanitize(html || "");
    // DOMPurify should always be present (bundled in the same package) —
    // this is a last-resort fallback, not the expected path.
    return escapeHtml(html);
  }

  // Grading mirrors the server (schultask-backend/src/assignments/grading.ts), so an exported quiz
  // scores the same as the online one. Keep the two in step.
  function normalizeText(value) {
    return String(value == null ? "" : value).normalize("NFC").trim().replace(/\s+/g, " ").toLocaleLowerCase("de");
  }

  function parseNumber(value) {
    var cleaned = String(value == null ? "" : value).trim().replace(",", ".");
    if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(cleaned)) return null;
    var parsed = Number(cleaned);
    return isFinite(parsed) ? parsed : null;
  }

  // Opinion, text and outcome questions have no right answer, so they stay out of the score.
  function isGraded(question) {
    return question.type !== "survey" && question.type !== "essay" && question.type !== "personality";
  }

  function personalityOutcome(questions, answers) {
    var counts = {};
    var order = [];
    questions.forEach(function (q) {
      if (q.type !== "personality") return;
      var chosen = (q.options || []).filter(function (o) { return o.id === answers[q.id]; })[0];
      var outcome = chosen && chosen.outcome ? String(chosen.outcome).trim() : "";
      if (!outcome) return;
      if (!counts[outcome]) { counts[outcome] = 0; order.push(outcome); }
      counts[outcome]++;
    });
    var best = null;
    order.forEach(function (o) { if (best === null || counts[o] > counts[best]) best = o; });
    return best;
  }

  function isQuestionCorrect(question, answer) {
    var list = Array.isArray(answer) ? answer : null;
    switch (question.type) {
      case "multiple": {
        var correct = {};
        (question.correctOptionIds || []).forEach(function (id) {
          correct[id] = true;
        });
        var given = Array.isArray(answer) ? answer : answer ? [answer] : [];
        if (given.length !== (question.correctOptionIds || []).length) return false;
        return given.every(function (id) {
          return correct[id];
        });
      }
      case "text":
        return (
          typeof answer === "string" &&
          normalizeText(answer) !== "" &&
          (question.acceptedAnswers || []).some(function (a) {
            return normalizeText(a) === normalizeText(answer);
          })
        );
      case "numeric": {
        var parsed = parseNumber(answer);
        if (parsed === null || typeof question.numericAnswer !== "number") return false;
        var tolerance = typeof question.tolerance === "number" && question.tolerance > 0 ? question.tolerance : 0;
        return Math.abs(parsed - question.numericAnswer) <= tolerance + 1e-9;
      }
      case "fill_blank": {
        var blanks = question.blanks || [];
        return (
          !!list &&
          blanks.length > 0 &&
          list.length === blanks.length &&
          blanks.every(function (accepted, k) {
            return (
              normalizeText(list[k]) !== "" &&
              accepted.some(function (a) {
                return normalizeText(a) === normalizeText(list[k]);
              })
            );
          })
        );
      }
      case "match": {
        var pairs = question.pairs || [];
        return (
          !!list &&
          pairs.length > 0 &&
          list.length === pairs.length &&
          pairs.every(function (p, k) {
            return !!p.correctOptionId && list[k] === p.correctOptionId;
          })
        );
      }
      case "hotspot": {
        var m = /^(\d{1,3}(?:\.\d+)?),(\d{1,3}(?:\.\d+)?)$/.exec(typeof answer === "string" ? answer : "");
        if (!m) return false;
        var px = Number(m[1]);
        var py = Number(m[2]);
        return (question.regions || []).some(function (r) {
          return px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h && px <= 100 && py <= 100;
        });
      }
      case "survey":
      case "essay":
      case "personality":
        return false;
      case "order": {
        var opts = question.options || [];
        return (
          !!list &&
          opts.length > 1 &&
          list.length === opts.length &&
          opts.every(function (o, k) {
            return list[k] === o.id;
          })
        );
      }
      default:
        return answer === question.correctOptionId;
    }
  }

  function recordQuizResult(lessonId, blockId, result) {
    stateOf(lessonId).blocks[blockId] = result;
    delete retrying[blockId];
    saveProgress();
    render();
  }

  function markComplete(lessonId) {
    stateOf(lessonId).done = true;
    saveProgress();
    render();
  }

  function renderSidebar() {
    var doneCount = allLessons.filter(isDone).length;
    var pct = allLessons.length ? Math.round((doneCount / allLessons.length) * 100) : 0;

    var html = "";
    html += "<h1>" + escapeHtml(COURSE.title) + "</h1>";
    if (COURSE.description) html += '<p class="st-desc">' + escapeHtml(COURSE.description) + "</p>";
    html += '<div class="st-progress-track"><div class="st-progress-fill" style="width:' + pct + '%"></div></div>';

    COURSE.modules.forEach(function (mod) {
      html += '<div class="st-module"><p class="st-module-title">' + escapeHtml(mod.title) + "</p>";
      (mod.lessons || []).forEach(function (lesson) {
        var isActive = lesson.id === activeLessonId;
        var isDone = !!(completed[lesson.id] && completed[lesson.id].done);
        html +=
          '<button type="button" class="st-lesson-btn' +
          (isActive ? " active" : "") +
          (isDone ? " done" : "") +
          '" data-lesson-id="' +
          lesson.id +
          '"><span class="st-check"></span>' +
          escapeHtml(lesson.title) +
          "</button>";
      });
      html += "</div>";
    });
    return html;
  }

  // A lesson is an ordered list of blocks (text, image, video, audio, file, embed, acknowledgement, interactive, quiz)
  // rather than a single typed piece of content — this concatenates each
  // block's own rendering in order, same per-type markup the old
  // single-content renderLessonBody produced.
  // Which page of each lesson the learner is on. It is kept while the course stays open.
  var pageAt = {};

  // A lesson is shown one page at a time, with arrows to go back and on. The export gave every block its page
  // number, the same pages the app shows. A picture with a layout of left or right sits beside the text after it.
  function renderBlocks(lesson) {
    var pages = [];
    (lesson.blocks || []).forEach(function (block) {
      if (block.page === undefined || block.page < 0) return;
      (pages[block.page] = pages[block.page] || []).push(block);
    });
    pages = pages.filter(function (p) { return p && p.length; });
    if (!pages.length) return '<p class="st-empty">No content.</p>';
    var current = Math.min(pageAt[lesson.id] || 0, pages.length - 1);
    var html = "";
    pages.forEach(function (blocks, n) {
      html += '<section class="st-page" data-page="' + n + '"' + (n === current ? "" : " hidden") + ">";
      for (var i = 0; i < blocks.length; i++) {
        var block = blocks[i];
        var next = blocks[i + 1];
        if (block.type === "image" && (block.layout === "left" || block.layout === "right") && next && next.type === "text") {
          html += '<div class="st-block st-side st-side-' + block.layout + '"><div>' + renderBlock(lesson, block) + "</div><div>" + renderBlock(lesson, next) + "</div></div>";
          i++;
        } else {
          html += '<div class="st-block">' + renderBlock(lesson, block) + "</div>";
        }
      }
      html += "</section>";
    });
    if (pages.length > 1) {
      html +=
        '<div class="st-pager" data-pages="' + pages.length + '"><button type="button" class="st-btn st-secondary st-prev" aria-label="Previous step">\u2190 Back</button>' +
        '<span class="st-step"></span><button type="button" class="st-btn st-next" aria-label="Next step">Next \u2192</button></div>';
    }
    return html;
  }

  function renderBlock(lesson, block) {
    switch (block.type) {
      case "text":
        return renderText(block);
      case "image":
        return renderImage(lesson, block);
      case "video": {
        var src = block.assetPath ? encodeURI(block.assetPath) : block.contentUrl;
        return src
          ? '<video src="' + escapeHtml(src) + '" controls></video>'
          : '<p class="st-empty">No video attached.</p>';
      }
      case "audio":
        return block.assetPath
          ? '<audio src="' + escapeHtml(encodeURI(block.assetPath)) + '" controls></audio>'
          : '<p class="st-empty">No audio attached.</p>';
      case "file":
      case "embed":
        // Offline, a frame to another site may not load, so both open as a link.
        return block.contentUrl
          ? '<a class="st-btn" href="' + escapeHtml(block.contentUrl) + '" target="_blank" rel="noopener">' + (block.type === "embed" ? "Open video" : "Open attachment") + "</a>"
          : '<p class="st-empty">Nothing linked.</p>';
      case "acknowledgement":
        return renderAcknowledgement(lesson, block);
      case "interactive":
        return renderInteractive(block.content || {});
      case "quiz":
        return renderQuiz(lesson, block);
      case "practice":
        return renderPractice(block);
      default:
        return '<p class="st-empty">No content.</p>';
    }
  }

  // Text blocks come in a few looks. All of them are plain text except the plain paragraph, which is html.
  function renderText(block) {
    if (block.variant === "callout") {
      return '<div class="st-callout"><strong>' + escapeHtml(block.label || "Remember") + "</strong> " + escapeHtml(block.body) + "</div>";
    }
    if (block.variant === "example") {
      return '<div class="st-example"><strong>' + escapeHtml(block.title || "Example") + "</strong><p>" + escapeHtml(block.body) + "</p></div>";
    }
    if (block.variant === "self_check") {
      return (
        '<details class="st-selfcheck"><summary>Check yourself: ' + escapeHtml(block.prompt) + "</summary><p>" + escapeHtml(block.answer) + "</p></details>"
      );
    }
    if (block.variant === "statement") return '<div class="st-statement">' + sanitize(block.body) + "</div>";
    if (block.variant === "quote") {
      return '<blockquote class="st-quote">' + sanitize(block.body) + (block.label ? "<cite>" + escapeHtml(block.label) + "</cite>" : "") + "</blockquote>";
    }
    if (block.variant === "steps") {
      var steps = '<ol class="st-steps">';
      (block.items || []).forEach(function (item) {
        steps += "<li><strong>" + escapeHtml(item.title) + "</strong><p>" + escapeHtml(item.body) + "</p></li>";
      });
      return steps + "</ol>";
    }
    if (block.variant === "cards") {
      var cards = '<ol class="st-cards">';
      (block.items || []).forEach(function (item) {
        cards += "<li><strong>" + escapeHtml(item.title) + "</strong><p>" + escapeHtml(item.body) + "</p></li>";
      });
      return cards + "</ol>";
    }
    return '<div class="st-body">' + sanitize(block.body) + "</div>";
  }

  var IMAGE_WIDTH = { small: "33%", medium: "66%", full: "100%" };
  var IMAGE_MARGIN = { left: "0 auto 0 0", center: "0 auto", right: "0 0 0 auto" };

  // An image with its caption, and pins that open a tip when pressed. The pins and tips are plain
  // buttons and text, wired in wireInteractions() without a re-render, so an open tip stays open.
  function renderImage(lesson, block) {
    if (!block.assetPath) return '<p class="st-empty">No image attached.</p>';
    var html =
      '<figure class="st-figure' + (block.role === "hero" ? " st-hero" : "") + '" style="width:' + (IMAGE_WIDTH[block.size] || "100%") + ";margin:" + (IMAGE_MARGIN[block.align] || "0 auto 0 0") + '">' +
      '<div class="st-image-wrap"><img src="' + escapeHtml(encodeURI(block.assetPath)) + '" alt="' + escapeHtml(block.alt || lesson.title) + '" />';
    (block.hotspots || []).forEach(function (h, i) {
      html +=
        '<button type="button" class="st-pin" style="left:' + Number(h.x) + "%;top:" + Number(h.y) + '%" aria-expanded="false" aria-label="' +
        escapeHtml("Tip " + (i + 1) + ": " + h.title) + '" data-tip="tip-' + escapeHtml(block.id) + "-" + i + '">' + (i + 1) + "</button>";
    });
    html += "</div>";
    (block.hotspots || []).forEach(function (h, i) {
      html +=
        '<div class="st-tip" id="tip-' + escapeHtml(block.id) + "-" + i + '" hidden><strong>' + escapeHtml(h.title) + "</strong><p>" + escapeHtml(h.body) + "</p></div>";
    });
    if (block.caption) html += "<figcaption>" + escapeHtml(block.caption) + "</figcaption>";
    return html + "</figure>";
  }

  // Accordion, flashcards and timeline. All text is escaped, never HTML.
  function renderInteractive(content) {
    var html = "";
    if (content.kind === "accordion") {
      (content.items || []).forEach(function (item) {
        html += '<details class="st-accordion"><summary>' + escapeHtml(item.title) + "</summary><p>" + escapeHtml(item.body) + "</p></details>";
      });
    } else if (content.kind === "flashcards") {
      (content.cards || []).forEach(function (card) {
        html +=
          '<button type="button" class="st-flashcard" aria-pressed="false"><span class="st-front">' + escapeHtml(card.front) +
          '</span><span class="st-back" hidden>' + escapeHtml(card.back) + "</span></button>";
      });
    } else if (content.kind === "timeline") {
      html += '<ol class="st-timeline">';
      (content.events || []).forEach(function (ev) {
        html += "<li><time>" + escapeHtml(ev.date) + "</time><strong>" + escapeHtml(ev.title) + "</strong><p>" + escapeHtml(ev.body) + "</p></li>";
      });
      html += "</ol>";
    }
    return html || '<p class="st-empty">No content.</p>';
  }

  // Confirming is remembered per block, and the lesson cannot be completed before every statement
  // in it is confirmed (the same rule as the in-app player).
  function renderAcknowledgement(lesson, block) {
    var state = completed[lesson.id];
    var done = !!(state && state.acks && state.acks[block.id]);
    return (
      '<div class="st-ack"><p>' + escapeHtml(block.text) + "</p>" +
      (done
        ? '<p class="st-ack-done" role="status">Confirmed</p>'
        : '<button type="button" class="st-btn st-ack-btn" data-block-id="' + escapeHtml(block.id) + '">I have read and understood this</button>') +
      "</div>"
    );
  }

  function confirmAcknowledgement(lessonId, blockId) {
    stateOf(lessonId).acks[blockId] = true;
    saveProgress();
    render();
  }

  // Pins, flashcards and acknowledgements need handlers after each render.
  function wireInteractions() {
    var pins = document.querySelectorAll(".st-pin");
    for (var i = 0; i < pins.length; i++) {
      pins[i].addEventListener("click", function (e) {
        var pin = e.currentTarget;
        var tip = document.getElementById(pin.getAttribute("data-tip"));
        var open = pin.getAttribute("aria-expanded") === "true";
        pin.setAttribute("aria-expanded", open ? "false" : "true");
        if (tip) tip.hidden = open;
      });
    }
    var cards = document.querySelectorAll(".st-flashcard");
    for (var c = 0; c < cards.length; c++) {
      cards[c].addEventListener("click", function (e) {
        var card = e.currentTarget;
        var turned = card.getAttribute("aria-pressed") === "true";
        card.setAttribute("aria-pressed", turned ? "false" : "true");
        card.querySelector(".st-front").hidden = !turned;
        card.querySelector(".st-back").hidden = turned;
      });
    }
    var finds = document.querySelectorAll(".st-find");
    for (var f = 0; f < finds.length; f++) {
      finds[f].addEventListener("click", function (e) {
        var box = e.currentTarget.getBoundingClientRect();
        var x = Math.min(100, Math.max(0, Math.round(((e.clientX - box.left) / box.width) * 1000) / 10));
        var y = Math.min(100, Math.max(0, Math.round(((e.clientY - box.top) / box.height) * 1000) / 10));
        e.currentTarget.querySelector("input").value = x + "," + y;
        var marker = e.currentTarget.querySelector(".st-marker");
        marker.style.left = x + "%";
        marker.style.top = y + "%";
        marker.hidden = false;
      });
    }
    var acks = document.querySelectorAll(".st-ack-btn");
    for (var a = 0; a < acks.length; a++) {
      acks[a].addEventListener("click", function (e) {
        confirmAcknowledgement(activeLessonId, e.currentTarget.getAttribute("data-block-id"));
      });
    }
  }

  function fieldName(block, q) {
    return "q-" + block.id + "-" + q.id;
  }

  function selectHtml(name, index, options, label) {
    var html = '<select class="st-select" name="' + escapeHtml(name) + '" data-index="' + index + '" aria-label="' + escapeHtml(label) + '"><option value="">Choose...</option>';
    options.forEach(function (o) {
      html += '<option value="' + escapeHtml(o.value) + '">' + escapeHtml(o.label) + "</option>";
    });
    return html + "</select>";
  }

  function renderQuestion(block, q, qi) {
    var name = fieldName(block, q);
    var heading = (qi + 1) + ". ";
    var html;
    if (q.type === "fill_blank") {
      var parts = String(q.prompt || "").split("___");
      var bank = [];
      if (q.wordBank) {
        (q.blanks || []).forEach(function (a) {
          if (a[0] && bank.indexOf(a[0]) < 0) bank.push(a[0]);
        });
        (q.distractors || []).forEach(function (d) {
          if (bank.indexOf(d) < 0) bank.push(d);
        });
        bank.sort();
      }
      html = "<p><strong>" + heading + "</strong>";
      parts.forEach(function (part, k) {
        html += escapeHtml(part);
        if (k < parts.length - 1) {
          html += q.wordBank
            ? selectHtml(name, k, bank.map(function (w) { return { value: w, label: w }; }), "Gap " + (k + 1))
            : '<input type="text" class="st-gap" name="' + escapeHtml(name) + '" data-index="' + k + '" aria-label="Gap ' + (k + 1) + '" autocomplete="off" />';
        }
      });
      return html + "</p>";
    }
    html = "<p><strong>" + heading + escapeHtml(q.prompt) + "</strong></p>";
    if (q.type === "text" || q.type === "numeric") {
      return html + '<input type="text" class="st-gap" name="' + escapeHtml(name) + '"' + (q.type === "numeric" ? ' inputmode="decimal"' : "") + ' aria-label="Your answer" autocomplete="off" />';
    }
    if (q.type === "hotspot") {
      var img = q.imageAssetPath;
      if (!img) return html + '<p class="st-empty">The picture for this question is missing.</p>';
      return (
        html +
        '<p class="st-hint">Click the picture where the answer is.</p><div class="st-image-wrap st-find"><img src="' + escapeHtml(encodeURI(img)) + '" alt="" />' +
        '<span class="st-marker" hidden></span><input type="hidden" name="' + escapeHtml(name) + '" /></div>'
      );
    }
    if (q.type === "essay") {
      return html + '<textarea class="st-essay" rows="4" maxlength="2000" name="' + escapeHtml(name) + '" aria-label="Your answer"></textarea>';
    }
    if (q.type === "match") {
      var rights = (q.options || []).map(function (o) { return { value: o.id, label: o.text }; });
      (q.pairs || []).forEach(function (p, k) {
        html += '<div class="st-match"><span>' + escapeHtml(p.left) + "</span>" + selectHtml(name, k, rights, "Match for " + p.left) + "</div>";
      });
      return html;
    }
    if (q.type === "order") {
      // Shown backwards so the right order is never on screen. The learner gives each item a position.
      var items = (q.options || []).slice().reverse();
      var positions = items.map(function (_, k) { return { value: String(k + 1), label: String(k + 1) }; });
      items.forEach(function (o) {
        html += '<div class="st-match"><span>' + escapeHtml(o.text) + "</span>" + selectHtml(name, o.id, positions, "Position of " + o.text) + "</div>";
      });
      return html;
    }
    var inputType = q.type === "multiple" ? "checkbox" : "radio";
    (q.options || []).forEach(function (opt) {
      html += '<label class="st-quiz-option"><input type="' + inputType + '" name="' + escapeHtml(name) + '" value="' + escapeHtml(opt.id) + '" /> ' + escapeHtml(opt.text) + "</label>";
    });
    return html;
  }

  // What the learner entered for one question, in the shape isQuestionCorrect expects.
  function readAnswer(form, block, q) {
    var els = form.querySelectorAll('[name="' + fieldName(block, q) + '"]');
    var list = Array.prototype.slice.call(els);
    if (q.type === "multiple") {
      return list.filter(function (el) { return el.checked; }).map(function (el) { return el.value; });
    }
    if (q.type === "text" || q.type === "numeric" || q.type === "hotspot" || q.type === "essay") return list[0] ? list[0].value : "";
    if (q.type === "fill_blank" || q.type === "match") {
      return list
        .sort(function (a, b) { return Number(a.getAttribute("data-index")) - Number(b.getAttribute("data-index")); })
        .map(function (el) { return el.value; });
    }
    if (q.type === "order") {
      // Item ids sorted by the position chosen. Missing or repeated positions can never be right.
      var chosen = list.map(function (el) { return { id: el.getAttribute("data-index"), pos: Number(el.value) }; });
      var seen = {};
      var valid = chosen.every(function (c) {
        if (!c.pos || seen[c.pos]) return false;
        seen[c.pos] = true;
        return true;
      });
      return valid ? chosen.sort(function (a, b) { return a.pos - b.pos; }).map(function (c) { return c.id; }) : [];
    }
    var checked = list.filter(function (el) { return el.checked; })[0];
    return checked ? checked.value : null;
  }

  function renderQuiz(lesson, block) {
    var questions = block.questions || [];
    if (questions.length === 0) return '<p class="st-empty">This quiz has no questions.</p>';

    // render() rebuilds #app from scratch on every state change (simplest
    // correct approach for a ~200-line vanilla player), which would wipe a
    // result written directly into the DOM by the submit handler before the
    // learner ever saw it — so the result has to live in `completed` (state)
    // and be rendered from there, the same way the in-app QuizPlayer shows a
    // result screen instead of the form once a submission exists. Keyed by
    // blockId (not lessonId) since a lesson can now hold more than one quiz.
    var lessonState = completed[lesson.id];
    var existing = lessonState && lessonState.blocks && lessonState.blocks[block.id];
    if (existing && !retrying[block.id]) {
      // The same limit as in the app. 0 or nothing means no limit.
      var canRetry = !existing.passed && !(block.maxAttempts > 0 && existing.tries >= block.maxAttempts);
      return (
        '<div class="st-quiz-result ' +
        (existing.passed ? "pass" : "fail") +
        '">Score: ' +
        existing.scorePct +
        "% — " +
        (existing.passed ? "Passed" : "Not passed") +
        (existing.outcome ? " · Your result: " + escapeHtml(existing.outcome) : "") +
        "</div>" +
        (canRetry ? '<p><button type="button" class="st-btn st-secondary st-retry" data-block-id="' + escapeHtml(block.id) + '">Try again</button></p>' : "")
      );
    }

    var html = '<form class="quiz-form" data-block-id="' + block.id + '">';
    questions.forEach(function (q, qi) {
      html += '<div class="st-quiz-question" data-question-id="' + escapeHtml(q.id) + '">' + renderQuestion(block, q, qi);
      html += "</div>";
    });
    html += '<button type="submit" class="st-btn">Submit quiz</button>';
    html += "</form>";
    return html;
  }

  // The right answer in words, for the feedback of a practice question.
  function rightAnswerText(q) {
    function textOf(id) {
      var o = (q.options || []).filter(function (x) { return x.id === id; })[0];
      return o ? o.text : "";
    }
    if (q.type === "multiple") return (q.correctOptionIds || []).map(textOf).join(", ");
    if (q.type === "fill_blank") return (q.blanks || []).map(function (b) { return b[0]; }).join("; ");
    if (q.type === "text") return (q.acceptedAnswers || [])[0] || "";
    if (q.type === "numeric") return String(q.numericAnswer);
    if (q.type === "match") return (q.pairs || []).map(function (p) { return p.left + " = " + textOf(p.correctOptionId); }).join("; ");
    if (q.type === "order") return (q.options || []).map(function (o) { return o.text; }).join(", ");
    return textOf(q.correctOptionId);
  }

  // A practice block answers at once and keeps nothing, so it needs no form and no stored result.
  function renderPractice(block) {
    var questions = (block.questions || []).filter(isGraded);
    if (questions.length === 0) return '<p class="st-empty">No practice questions.</p>';
    var html = '<div class="st-practice" data-block-id="' + escapeHtml(block.id) + '">';
    if (block.scenario) html += '<div class="st-scenario"><strong>Scenario</strong><p>' + escapeHtml(block.scenario) + "</p></div>";
    questions.forEach(function (q, qi) {
      html += '<div class="st-quiz-question" data-question-id="' + escapeHtml(q.id) + '">' + renderQuestion(block, q, qi);
      html += '<button type="button" class="st-btn st-check">Check answer</button><div class="st-feedback" role="status"></div></div>';
    });
    return html + "</div>";
  }

  function wirePager(lesson) {
    var pager = document.querySelector(".st-pager");
    if (!pager) return;
    var total = Number(pager.getAttribute("data-pages"));
    function show(n) {
      n = Math.max(0, Math.min(total - 1, n));
      pageAt[lesson.id] = n;
      Array.prototype.forEach.call(document.querySelectorAll(".st-page"), function (el) {
        if (Number(el.getAttribute("data-page")) === n) el.removeAttribute("hidden");
        else el.setAttribute("hidden", "");
      });
      pager.querySelector(".st-step").textContent = "Step " + (n + 1) + " of " + total;
      pager.querySelector(".st-prev").disabled = n === 0;
      pager.querySelector(".st-next").disabled = n === total - 1;
      window.scrollTo(0, 0);
    }
    pager.querySelector(".st-prev").addEventListener("click", function () { show((pageAt[lesson.id] || 0) - 1); });
    pager.querySelector(".st-next").addEventListener("click", function () { show((pageAt[lesson.id] || 0) + 1); });
    show(Math.min(pageAt[lesson.id] || 0, total - 1));
  }

  function wirePractice(lesson) {
    var buttons = document.querySelectorAll(".st-practice .st-check");
    Array.prototype.forEach.call(buttons, function (button) {
      button.addEventListener("click", function () {
        var box = button.parentNode;
        var blockId = box.parentNode.getAttribute("data-block-id");
        var block = (lesson.blocks || []).filter(function (b) { return b.id === blockId; })[0];
        var q = block && (block.questions || []).filter(function (x) { return x.id === box.getAttribute("data-question-id"); })[0];
        if (!q) return;
        var ok = isQuestionCorrect(q, readAnswer(box, block, q));
        var feedback = box.querySelector(".st-feedback");
        feedback.className = "st-feedback " + (ok ? "pass" : "fail");
        feedback.innerHTML = "<strong>" + (ok ? "Correct." : "Not quite.") + "</strong>" + (ok ? "" : " Right answer: " + escapeHtml(rightAnswerText(q)) + ".") + (q.explanation ? " " + escapeHtml(q.explanation) : "");
        button.textContent = "Try again";
      });
    });
  }

  // Every quiz block in the active lesson gets its own form and its own
  // submit handler, scoped by data-block-id — a lesson can hold more than
  // one quiz block now, so wiring "the" quiz form (singular) isn't enough.
  function wireQuizzes(lesson) {
    Array.prototype.forEach.call(document.querySelectorAll(".st-retry"), function (button) {
      button.addEventListener("click", function () {
        retrying[button.getAttribute("data-block-id")] = true;
        render();
      });
    });
    var forms = document.querySelectorAll(".quiz-form");
    for (var i = 0; i < forms.length; i++) {
      wireQuizForm(lesson, forms[i]);
    }
  }

  function wireQuizForm(lesson, form) {
    var blockId = form.getAttribute("data-block-id");
    var block = (lesson.blocks || []).filter(function (b) {
      return b.id === blockId;
    })[0];
    if (!block) return;
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      var questions = block.questions || [];
      var correctCount = 0;
      var graded = 0;
      var answers = {};
      questions.forEach(function (q) {
        var answer = readAnswer(form, block, q);
        answers[q.id] = answer;
        if (!isGraded(q)) return;
        graded++;
        if (isQuestionCorrect(q, answer)) correctCount++;
      });
      var scorePct = graded === 0 ? 100 : Math.round((correctCount / graded) * 100);
      var outcome = personalityOutcome(questions, answers);
      var passed = scorePct >= passMark(block);
      var earlier = resultOf({ lessonId: lesson.id, block: block });

      // recordQuizResult() triggers a full re-render; renderQuiz() reads
      // the result back out of `completed` on that next render (see
      // above) — there's no DOM node here worth writing to first.
      recordQuizResult(lesson.id, blockId, { scorePct: scorePct, passed: passed, outcome: outcome, tries: (earlier ? earlier.tries : 0) + 1 });
    });
  }

  function renderMain() {
    var lesson = allLessons.filter(function (l) {
      return l.id === activeLessonId;
    })[0];
    if (!lesson) return '<p class="st-empty">Select a lesson to begin.</p>';

    var lessonState = completed[lesson.id];
    var isDone = !!(lessonState && lessonState.done);
    var quizBlocks = (lesson.blocks || []).filter(function (b) {
      return b.type === "quiz" && (b.questions || []).length > 0;
    });
    var allQuizzesAnswered = quizBlocks.every(function (b) {
      return lessonState && lessonState.blocks && lessonState.blocks[b.id];
    });
    var allConfirmed = (lesson.blocks || []).every(function (b) {
      return b.type !== "acknowledgement" || !b.text || !!(lessonState && lessonState.acks && lessonState.acks[b.id]);
    });

    var html = "<h2>" + escapeHtml(lesson.title) + "</h2>";
    html += renderBlocks(lesson);
    html +=
      '<p style="margin-top:20px"><button type="button" id="mark-complete" class="st-btn' +
      (isDone ? " st-secondary" : "") +
      '" ' +
      (isDone || !allQuizzesAnswered || !allConfirmed ? "disabled" : "") +
      ">" +
      (isDone ? "Completed" : "Mark complete") +
      "</button></p>";
    return html;
  }

  function render() {
    var app = document.getElementById("app");
    app.innerHTML = '<nav class="st-sidebar">' + renderSidebar() + '</nav><main class="st-main">' + renderMain() + "</main>";

    var buttons = app.querySelectorAll(".st-lesson-btn");
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].addEventListener("click", function (e) {
        activeLessonId = e.currentTarget.getAttribute("data-lesson-id");
        render();
      });
    }

    var markBtn = document.getElementById("mark-complete");
    if (markBtn) {
      markBtn.addEventListener("click", function () {
        markComplete(activeLessonId);
      });
    }

    var lesson = allLessons.filter(function (l) {
      return l.id === activeLessonId;
    })[0];
    if (lesson) {
      wireQuizzes(lesson);
      wirePractice(lesson);
      wirePager(lesson);
    }
    wireInteractions();
  }

  document.title = COURSE.title || "Course";
  activeLessonId = allLessons.length > 0 ? allLessons[0].id : null;
  render();

  window.addEventListener("beforeunload", function () {
    if (SCORM) SCORM.quit();
  });
})();
