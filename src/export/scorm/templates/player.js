/*
 * Standalone SCORM 1.2 course player. Vanilla JS, no build step, no network
 * dependency beyond the files shipped in this same zip — a SCORM package
 * has to work fully offline inside whatever iframe/sandbox the host LMS
 * puts it in.
 *
 * Reads course content from window.COURSE_DATA (generated per export by
 * the backend's ExportService — see schultask-backend/src/export). Reports
 * one aggregate cmi.core.lesson_status/score.raw to the host LMS via the
 * vendored pipwerks wrapper (scorm-api-wrapper.js), which no-ops safely
 * when no SCORM API is present in the window/frame ancestry — so opening
 * this file directly in a browser, with no LMS at all, still works.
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
  var STORAGE_KEY = "schultask-scorm-progress:" + (COURSE.id || "course");

  var completed = loadProgress();
  var activeLessonId = null;

  var allLessons = [];
  COURSE.modules.forEach(function (m) {
    (m.lessons || []).forEach(function (l) {
      allLessons.push(l);
    });
  });

  function loadProgress() {
    try {
      var raw = window.localStorage.getItem(STORAGE_KEY);
      return raw ? JSON.parse(raw) : {};
    } catch (e) {
      return {};
    }
  }

  function saveProgress() {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(completed));
    } catch (e) {
      /* localStorage unavailable (e.g. a very locked-down LMS iframe) —
         SCORM CMI data below is still reported, so progress isn't lost,
         only the same-page resume-without-SCORM convenience is. */
    }
  }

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

  function isQuestionCorrect(question, answer) {
    if (question.type === "multiple") {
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
    return answer === question.correctOptionId;
  }

  // A lesson is "done" once markComplete() has been called for it, same as
  // before blocks existed. Per-block quiz results (a lesson can now hold
  // more than one quiz block) live nested under that same completed[lessonId]
  // entry rather than in a separate top-level map, so the whole thing still
  // round-trips through the one localStorage blob.
  function recordQuizResult(lessonId, blockId, result) {
    var entry = completed[lessonId] || {};
    entry.blocks = entry.blocks || {};
    entry.blocks[blockId] = result;
    completed[lessonId] = entry;
    saveProgress();
    render();
  }

  function markComplete(lessonId) {
    var entry = completed[lessonId] || {};
    entry.done = true;
    completed[lessonId] = entry;
    saveProgress();
    reportProgressToScorm();
    render();
  }

  function reportProgressToScorm() {
    if (!SCORM) return;
    var doneCount = Object.keys(completed).filter(function (id) {
      return completed[id] && completed[id].done;
    }).length;
    if (allLessons.length > 0 && doneCount >= allLessons.length) {
      SCORM.set("cmi.core.lesson_status", "completed");
      var quizScores = [];
      allLessons.forEach(function (l) {
        var blockResults = (completed[l.id] && completed[l.id].blocks) || {};
        Object.keys(blockResults).forEach(function (blockId) {
          if (typeof blockResults[blockId].scorePct === "number") {
            quizScores.push(blockResults[blockId].scorePct);
          }
        });
      });
      if (quizScores.length > 0) {
        var avg = Math.round(quizScores.reduce(function (a, b) { return a + b; }, 0) / quizScores.length);
        SCORM.set("cmi.core.score.raw", String(avg));
      }
    } else {
      SCORM.set("cmi.core.lesson_status", "incomplete");
    }
    SCORM.save();
  }

  function renderSidebar() {
    var doneCount = Object.keys(completed).filter(function (id) {
      return completed[id] && completed[id].done;
    }).length;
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

  // A lesson is now an ordered list of blocks (text/image/video/file/quiz)
  // rather than a single typed piece of content — this concatenates each
  // block's own rendering in order, same per-type markup the old
  // single-content renderLessonBody produced.
  function renderBlocks(lesson) {
    var html = "";
    (lesson.blocks || []).forEach(function (block) {
      html += '<div class="st-block">' + renderBlock(lesson, block) + "</div>";
    });
    if (!html) html = '<p class="st-empty">No content.</p>';
    return html;
  }

  function renderBlock(lesson, block) {
    switch (block.type) {
      case "text":
        return '<div class="st-body">' + sanitize(block.body) + "</div>";
      case "image":
        return block.assetPath
          ? '<img src="' + encodeURI(block.assetPath) + '" alt="' + escapeHtml(lesson.title) + '" />'
          : '<p class="st-empty">No image attached.</p>';
      case "video": {
        var src = block.assetPath ? encodeURI(block.assetPath) : block.contentUrl;
        return src
          ? '<video src="' + escapeHtml(src) + '" controls></video>'
          : '<p class="st-empty">No video attached.</p>';
      }
      case "file":
        return block.contentUrl
          ? '<a class="st-btn" href="' + escapeHtml(block.contentUrl) + '" target="_blank" rel="noopener">Open attachment</a>'
          : '<p class="st-empty">No attachment linked.</p>';
      case "quiz":
        return renderQuiz(lesson, block);
      default:
        return '<p class="st-empty">No content.</p>';
    }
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
    if (existing && typeof existing.scorePct === "number") {
      return (
        '<div class="st-quiz-result ' +
        (existing.passed ? "pass" : "fail") +
        '">Score: ' +
        existing.scorePct +
        "% — " +
        (existing.passed ? "Passed" : "Not passed") +
        "</div>"
      );
    }

    var html = '<form class="quiz-form" data-block-id="' + block.id + '">';
    questions.forEach(function (q, qi) {
      var inputType = q.type === "multiple" ? "checkbox" : "radio";
      html += '<div class="st-quiz-question"><p><strong>' + (qi + 1) + ". " + escapeHtml(q.prompt) + "</strong></p>";
      (q.options || []).forEach(function (opt) {
        html +=
          '<label class="st-quiz-option"><input type="' +
          inputType +
          '" name="q-' +
          block.id +
          "-" +
          q.id +
          '" value="' +
          opt.id +
          '" /> ' +
          escapeHtml(opt.text) +
          "</label>";
      });
      html += "</div>";
    });
    html += '<button type="submit" class="st-btn">Submit quiz</button>';
    html += "</form>";
    return html;
  }

  // Every quiz block in the active lesson gets its own form and its own
  // submit handler, scoped by data-block-id — a lesson can hold more than
  // one quiz block now, so wiring "the" quiz form (singular) isn't enough.
  function wireQuizzes(lesson) {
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
      questions.forEach(function (q) {
        var answer;
        if (q.type === "multiple") {
          answer = Array.prototype.slice
            .call(form.querySelectorAll('input[name="q-' + blockId + "-" + q.id + '"]:checked'))
            .map(function (el) {
              return el.value;
            });
        } else {
          var checked = form.querySelector('input[name="q-' + blockId + "-" + q.id + '"]:checked');
          answer = checked ? checked.value : null;
        }
        if (isQuestionCorrect(q, answer)) correctCount++;
      });
      var scorePct = Math.round((correctCount / questions.length) * 100);
      var passingScorePct = typeof block.passingScorePct === "number" ? block.passingScorePct : 0;
      var passed = scorePct >= passingScorePct;

      // recordQuizResult() triggers a full re-render; renderQuiz() reads
      // the result back out of `completed` on that next render (see
      // above) — there's no DOM node here worth writing to first.
      recordQuizResult(lesson.id, blockId, { scorePct: scorePct, passed: passed });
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

    var html = "<h2>" + escapeHtml(lesson.title) + "</h2>";
    html += renderBlocks(lesson);
    html +=
      '<p style="margin-top:20px"><button type="button" id="mark-complete" class="st-btn' +
      (isDone ? " st-secondary" : "") +
      '" ' +
      (isDone || !allQuizzesAnswered ? "disabled" : "") +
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
    if (lesson) wireQuizzes(lesson);
  }

  document.title = COURSE.title || "Course";
  activeLessonId = allLessons.length > 0 ? allLessons[0].id : null;
  render();

  window.addEventListener("beforeunload", function () {
    if (SCORM) {
      reportProgressToScorm();
      SCORM.quit();
    }
  });
})();
