(function() {
    const SECRET_KEY = "ChangeMe_YourSecretKey_2026";
    const TOTAL_QUESTIONS = 25;
    const ATTEMPT_STORAGE_KEY = "cpp_final_test_attempt_v1";
    const RESULT_STORAGE_KEY = "cpp_final_test_result_v1";

    let quizQuestions = [];
    let currentIndex = 0;
    let score = 0;
    let selectedAnswerIndex = null;
    let violations = 0;
    let isTestActive = false;
    let isFinished = false;
    let studentName = "";
    let studentGroup = "";
    let startTimeMs = 0;
    let timerInterval = null;
    let blurTimer = null;
    let lastViolationTime = 0;

    const isTouchDevice = ('ontouchstart' in window) || (navigator.maxTouchPoints > 0);

    function xorDecipher(encodedText, key) {
        const binary = atob(encodedText);
        const keyBytes = new TextEncoder().encode(key);
        const decodedBytes = new Uint8Array(binary.length);

        for (let i = 0; i < binary.length; i++) {
            decodedBytes[i] = binary.charCodeAt(i) ^ keyBytes[i % keyBytes.length];
        }

        return new TextDecoder().decode(decodedBytes);
    }

    function toBase64Utf8(str) {
        const bytes = new TextEncoder().encode(str);
        let binary = '';
        for (let i = 0; i < bytes.length; i++) {
            binary += String.fromCharCode(bytes[i]);
        }
        return btoa(binary);
    }

    function fromBase64Utf8(b64) {
        const binary = atob(b64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
            bytes[i] = binary.charCodeAt(i);
        }
        return new TextDecoder().decode(bytes);
    }

    function formatDuration(totalSeconds) {
        const mins = Math.floor(totalSeconds / 60);
        const secs = totalSeconds % 60;
        return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
    }

    function shuffle(array) {
        for (let i = array.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [array[i], array[j]] = [array[j], array[i]];
        }
        return array;
    }

    function selectQuestionsByTopics(topicsData, count) {
        const selected = [];
        const pools = shuffle([...topicsData]).map(t => ({
            topic: t.topic,
            questions: shuffle([...t.questions]).map(q => ({ ...q, topic: t.topic }))
        }));

        let topicIdx = 0;
        let emptyTopics = 0;

        while (selected.length < count && emptyTopics < pools.length) {
            const currentPool = pools[topicIdx % pools.length];
            if (currentPool.questions.length > 0) {
                selected.push(currentPool.questions.pop());
                emptyTopics = 0;
            } else {
                emptyTopics++;
            }
            topicIdx++;
        }

        return shuffle(selected).map(q => ({
            ...q,
            answers: shuffle([...q.answers])
        }));
    }

    async function generateSignature(payloadString) {
        const encoder = new TextEncoder();
        const data = encoder.encode(payloadString + "|" + SECRET_KEY);
        const hashBuffer = await crypto.subtle.digest('SHA-256', data);
        const hashArray = Array.from(new Uint8Array(hashBuffer));
        return hashArray.map(b => b.toString(16).padStart(2, '0')).join('').substring(0, 16).toUpperCase();
    }

    // Состояние попытки: IN_PROGRESS / INTERRUPTED / COMPLETED или null (попытки не было)
    function getAttemptState() {
        try {
            return localStorage.getItem(ATTEMPT_STORAGE_KEY) || sessionStorage.getItem(ATTEMPT_STORAGE_KEY);
        } catch (e) {
            return null;
        }
    }

    function setAttemptLock(stateValue) {
        try {
            localStorage.setItem(ATTEMPT_STORAGE_KEY, stateValue);
            sessionStorage.setItem(ATTEMPT_STORAGE_KEY, stateValue);
        } catch (e) {}
    }

    // Сохраняем готовый сертификат (строку с QR), чтобы показать результат после перезагрузки/закрытия
    function saveResult(certificate) {
        try { localStorage.setItem(RESULT_STORAGE_KEY, certificate); } catch (e) {}
        try { sessionStorage.setItem(RESULT_STORAGE_KEY, certificate); } catch (e) {}
    }

    function loadResult() {
        try {
            return localStorage.getItem(RESULT_STORAGE_KEY) || sessionStorage.getItem(RESULT_STORAGE_KEY);
        } catch (e) {
            return null;
        }
    }

    function tryEnterFullscreen() {
        const el = document.documentElement;
        if (el.requestFullscreen) {
            el.requestFullscreen().catch(() => {});
        } else if (el.webkitRequestFullscreen) {
            try { el.webkitRequestFullscreen(); } catch (e) {}
        }
    }

    function cleanField(value) {
        // символ "|" является разделителем полей в сертификате
        return value.trim().split('|').join('/');
    }

    function parseCertificate(certificate) {
        const parts = certificate.split('.');
        if (parts.length !== 2) throw new Error('bad certificate');
        const payload = fromBase64Utf8(parts[0]);
        const fields = payload.split('|');
        if (fields.length !== 7) throw new Error('bad payload');
        const [name, group, scoreText, duration, violationsText, status, time] = fields;
        const [scored, total] = scoreText.split('/').map(Number);
        return { name, group, scored, total, duration, violations: violationsText, status, time };
    }

    // QR строится из той же строки, которую показываем текстом и проверяем в verify.html
    function renderQR(text, container) {
        container.innerHTML = '';
        const fallback = '<p class="hint">Не удалось построить QR-код. Используйте строку ниже.</p>';
        if (typeof qrcode === "undefined") {
            container.innerHTML = fallback;
            return;
        }
        try {
            // qrcode-generator: qrcode(typeNumber, errorCorrectionLevel) -> addData -> make -> createDataURL
            const qr = qrcode(0, 'M');
            qr.addData(text);
            qr.make();
            const img = document.createElement('img');
            img.alt = 'QR-код результата';
            img.src = qr.createDataURL(8, 4);
            img.style.maxWidth = '100%';
            img.style.height = 'auto';
            container.appendChild(img);
        } catch (e) {
            container.innerHTML = fallback;
        }
    }

    // Показываем результат строго по сертификату: то, что видит преподаватель, совпадает с QR
    function renderResult(certificate) {
        const info = parseCertificate(certificate);
        const percent = info.total > 0 ? Math.round((info.scored / info.total) * 100) : 0;

        const banner = document.getElementById('status-banner');
        if (info.status === 'ABORTED') {
            banner.className = 'status-fail';
            banner.textContent = 'ТЕСТ ПРЕРВАН ИЗ-ЗА НАРУШЕНИЯ ПРАВИЛ';
        } else {
            banner.className = 'status-ok';
            banner.textContent = 'Тест завершён в штатном режиме';
        }

        document.getElementById('res-name').textContent = info.name;
        document.getElementById('res-group').textContent = info.group;
        document.getElementById('res-score').textContent = info.scored;
        document.getElementById('res-total').textContent = info.total;
        document.getElementById('res-percent').textContent = percent;
        document.getElementById('res-duration').textContent = info.duration;
        document.getElementById('res-violations').textContent = info.violations;
        document.getElementById('res-time').textContent = info.time;

        document.getElementById('cert-raw-text').textContent = certificate;
        renderQR(certificate, document.getElementById('qr-container'));

        document.getElementById('start-screen').classList.add('hidden');
        document.getElementById('quiz-screen').classList.add('hidden');
        document.getElementById('result-screen').classList.remove('hidden');
    }

    function registerViolation(reason) {
        if (!isTestActive) return;

        const now = Date.now();
        if (now - lastViolationTime < 1500) return;
        lastViolationTime = now;

        violations++;
        document.getElementById('violation-counter').textContent = `Нарушений: ${violations}/1`;

        if (violations === 1) {
            document.getElementById('warning-text').textContent =
                `${reason} Это первое предупреждение. При повторном уходе тест будет завершён автоматически.`;
            document.getElementById('blur-overlay').classList.remove('hidden');
        } else if (violations >= 2) {
            document.getElementById('blur-overlay').classList.add('hidden');
            finishTest(true);
        }
    }

    document.addEventListener('keydown', function(e) {
        if (!isTestActive) return;

        if (
            e.key === 'F12' ||
            (e.ctrlKey && e.shiftKey && ['I', 'J', 'C', 'i', 'j', 'c'].includes(e.key)) ||
            (e.ctrlKey && ['U', 'S', 'P', 'C', 'A', 'u', 's', 'p', 'c', 'a'].includes(e.key)) ||
            (e.metaKey && e.altKey && ['I', 'J', 'C', 'i', 'j', 'c'].includes(e.key)) ||
            (e.metaKey && ['C', 'A', 'P', 'S', 'c', 'a', 'p', 's'].includes(e.key))
        ) {
            e.preventDefault();
            return false;
        }

        if (e.key === 'PrintScreen') {
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText('').catch(() => {});
            }
            document.body.style.filter = 'blur(20px)';
            setTimeout(() => { document.body.style.filter = 'none'; }, 1500);
        }
    });

    if (!isTouchDevice) {
        setInterval(function() {
            if (!isTestActive) return;
            const start = performance.now();
            debugger;
            if (performance.now() - start > 120) {
                registerViolation("Обнаружено открытие инструментов разработчика.");
            }
        }, 2500);
    }

    document.addEventListener('visibilitychange', () => {
        if (!isTestActive) return;
        if (document.hidden) {
            clearTimeout(blurTimer);
            registerViolation("Обнаружен уход со вкладки или сворачивание браузера.");
        }
    });

    window.addEventListener('blur', () => {
        if (!isTestActive || document.hidden) return;
        clearTimeout(blurTimer);
        blurTimer = setTimeout(() => {
            if (isTestActive && !document.hasFocus()) {
                registerViolation("Окно теста потеряло фокус.");
            }
        }, 700);
    });

    window.addEventListener('focus', () => {
        clearTimeout(blurTimer);
    });

    window.addEventListener('beforeunload', () => {
        // Уход из теста во время попытки считается использованием попытки
        if (isTestActive) {
            setAttemptLock("INTERRUPTED");
        }
    });

    document.getElementById('resume-btn').addEventListener('click', () => {
        document.getElementById('blur-overlay').classList.add('hidden');
        tryEnterFullscreen();
    });

    document.getElementById('start-btn').addEventListener('click', () => {
        if (getAttemptState()) {
            alert("Повторная попытка прохождения теста на этом устройстве запрещена.");
            return;
        }

        studentName = cleanField(document.getElementById('student-name').value);
        studentGroup = cleanField(document.getElementById('student-group').value);

        if (!studentName || !studentGroup) {
            alert("Пожалуйста, введите ФИО и номер группы.");
            return;
        }

        if (typeof ENCRYPTED_QUIZ_DATA === "undefined") {
            alert("Не найдена зашифрованная база вопросов (questions_enc.js).");
            return;
        }

        try {
            const rawJson = xorDecipher(ENCRYPTED_QUIZ_DATA, SECRET_KEY);
            const allTopics = JSON.parse(rawJson);
            quizQuestions = selectQuestionsByTopics(allTopics, TOTAL_QUESTIONS);
        } catch (err) {
            alert("Ошибка расшифровки базы вопросов.");
            return;
        }

        if (!quizQuestions.length) {
            alert("В базе нет вопросов.");
            return;
        }

        setAttemptLock("IN_PROGRESS");
        startTimeMs = Date.now();
        document.getElementById('elapsed-timer').textContent = "Время: 00:00";

        clearInterval(timerInterval);
        timerInterval = setInterval(() => {
            if (!isTestActive) return;
            const sec = Math.floor((Date.now() - startTimeMs) / 1000);
            document.getElementById('elapsed-timer').textContent = `Время: ${formatDuration(sec)}`;
        }, 1000);

        tryEnterFullscreen();
        isTestActive = true;
        document.getElementById('start-screen').classList.add('hidden');
        document.getElementById('quiz-screen').classList.remove('hidden');
        renderQuestion();
    });

    function renderQuestion() {
        selectedAnswerIndex = null;
        document.getElementById('next-btn').disabled = true;

        const q = quizQuestions[currentIndex];
        document.getElementById('progress-text').textContent = `Вопрос ${currentIndex + 1} из ${quizQuestions.length}`;
        document.getElementById('topic-badge').textContent = q.topic;
        document.getElementById('question-text').textContent = q.text;

        const container = document.getElementById('answers-container');
        container.innerHTML = '';

        q.answers.forEach((ans, idx) => {
            const div = document.createElement('div');
            div.className = 'answer-option';
            div.textContent = ans.text;
            div.addEventListener('click', () => {
                document.querySelectorAll('.answer-option').forEach(el => el.classList.remove('selected'));
                div.classList.add('selected');
                selectedAnswerIndex = idx;
                document.getElementById('next-btn').disabled = false;
            });
            container.appendChild(div);
        });
    }

    document.getElementById('next-btn').addEventListener('click', () => {
        if (selectedAnswerIndex === null) return;

        if (quizQuestions[currentIndex].answers[selectedAnswerIndex].isCorrect) {
            score++;
        }

        currentIndex++;
        if (currentIndex < quizQuestions.length) {
            renderQuestion();
        } else {
            finishTest(false);
        }
    });

    async function finishTest(forcedByViolation) {
        if (isFinished) return;
        isFinished = true;
        isTestActive = false;
        setAttemptLock("COMPLETED");
        clearInterval(timerInterval);
        clearTimeout(blurTimer);

        if (document.fullscreenElement) {
            document.exitFullscreen().catch(() => {});
        }

        const elapsedSeconds = startTimeMs > 0 ? Math.max(0, Math.floor((Date.now() - startTimeMs) / 1000)) : 0;
        const durationFormatted = formatDuration(elapsedSeconds);
        const total = quizQuestions.length;
        const timestamp = new Date().toLocaleString('ru-RU');
        const statusFlag = forcedByViolation ? "ABORTED" : "OK";

        const rawPayload = [studentName, studentGroup, `${score}/${total}`, durationFormatted, violations, statusFlag, timestamp].join('|');
        const signature = await generateSignature(rawPayload);
        const certificate = toBase64Utf8(rawPayload) + "." + signature;

        saveResult(certificate);
        renderResult(certificate);
    }

    function init() {
        const saved = loadResult();
        if (saved) {
            try {
                renderResult(saved);
                return;
            } catch (e) {
                // сохранённая строка повреждена — переходим к проверке состояния попытки
            }
        }

        const state = getAttemptState();
        if (state) {
            const notice = document.getElementById('lock-notice');
            notice.textContent = state === 'COMPLETED'
                ? 'Тест на этом устройстве уже пройден, но сохранённый результат не найден. Обратитесь к преподавателю.'
                : 'Попытка на этом устройстве уже использована и прервана. Повторное прохождение недоступно. Обратитесь к преподавателю.';
            notice.classList.remove('hidden');
        }
    }

    init();
})();
