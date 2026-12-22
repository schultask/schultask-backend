import { CourseCategory, Difficulty, PrismaClient } from '@prisma/client';

// Ready-made German courses (FA1.3.1). The text is short sample content so the
// catalog works end to end; it is NOT legal advice and must be replaced or
// checked by a domain expert before release (see licenseTerms).

type Quiz = { prompt: string; options: string[]; correct: number; explanation: string }[];
type CatalogCourse = {
  title: string;
  description: string;
  category: CourseCategory;
  difficulty: Difficulty;
  topics: string[];
  outcomes: string[];
  modules: { title: string; lessons: { title: string; minutes: number; body: string }[] }[];
  quiz: Quiz;
};

const COURSES: CatalogCourse[] = [
  {
    title: 'Arbeitssicherheit im Büro',
    description: 'Sicher arbeiten: Unfälle vermeiden, Fluchtwege kennen, richtig reagieren.',
    category: 'safety',
    difficulty: 'beginner',
    topics: ['arbeitssicherheit', 'unterweisung', 'brandschutz'],
    outcomes: ['Gefahren am Arbeitsplatz erkennen', 'Fluchtwege und Sammelplatz kennen', 'Bei einem Unfall richtig handeln'],
    modules: [
      {
        title: 'Gefahren erkennen',
        lessons: [
          { title: 'Stolpern, Stürzen, Ergonomie', minutes: 4, body: '<p>Die häufigsten Unfälle im Büro sind Stolpern und Stürzen. Halten Sie Wege frei, verlegen Sie Kabel sicher und stellen Sie Bildschirm und Stuhl passend ein.</p>' },
          { title: 'Elektrische Geräte', minutes: 3, body: '<p>Defekte Kabel und Steckdosen melden Sie sofort. Reparieren Sie elektrische Geräte nie selbst.</p>' },
        ],
      },
      {
        title: 'Im Notfall',
        lessons: [
          { title: 'Brandschutz und Fluchtwege', minutes: 4, body: '<p>Kennen Sie den nächsten Notausgang und den Sammelplatz. Bei Alarm: Ruhe bewahren, Arbeitsplatz verlassen, Aufzüge nicht benutzen.</p>' },
          { title: 'Erste Hilfe', minutes: 4, body: '<p>Notruf 112 wählen, Unfallstelle sichern, Erste Hilfe leisten. Jeder Unfall wird dem Vorgesetzten gemeldet und im Verbandbuch eingetragen.</p>' },
        ],
      },
    ],
    quiz: [
      { prompt: 'Welche Nummer wählen Sie im Notfall?', options: ['110', '112', '116 117'], correct: 1, explanation: '112 ist die europäische Notrufnummer.' },
      { prompt: 'Dürfen Sie bei einem Feueralarm den Aufzug nutzen?', options: ['Ja', 'Nein'], correct: 1, explanation: 'Im Brandfall fallen Aufzüge aus oder werden zur Falle.' },
      { prompt: 'Was tun Sie bei einem defekten Kabel?', options: ['Selbst reparieren', 'Sofort melden', 'Ignorieren'], correct: 1, explanation: 'Defekte Geräte werden gemeldet und nicht selbst repariert.' },
    ],
  },
  {
    title: 'Datenschutz (DSGVO) Grundlagen',
    description: 'Was personenbezogene Daten sind und wie Sie im Alltag richtig damit umgehen.',
    category: 'data_protection',
    difficulty: 'beginner',
    topics: ['dsgvo', 'datenschutz', 'personenbezogene daten'],
    outcomes: ['Personenbezogene Daten erkennen', 'Die Rechtsgrundlagen der Verarbeitung nennen', 'Bei einer Datenpanne richtig handeln'],
    modules: [
      {
        title: 'Grundlagen',
        lessons: [
          { title: 'Was sind personenbezogene Daten?', minutes: 4, body: '<p>Personenbezogene Daten sind alle Angaben, die sich auf eine Person beziehen lassen, zum Beispiel Name, E-Mail-Adresse oder Kundennummer.</p>' },
          { title: 'Rechtsgrundlagen', minutes: 4, body: '<p>Daten dürfen nur mit einer Rechtsgrundlage verarbeitet werden, etwa Einwilligung, Vertrag oder gesetzliche Pflicht. Erheben Sie nur, was Sie wirklich brauchen.</p>' },
        ],
      },
      {
        title: 'Im Alltag',
        lessons: [
          { title: 'Auskunft und Löschung', minutes: 3, body: '<p>Betroffene dürfen Auskunft, Berichtigung und Löschung verlangen. Leiten Sie solche Anfragen sofort an die zuständige Stelle weiter.</p>' },
          { title: 'Datenpannen melden', minutes: 3, body: '<p>Ein falsch versendeter Anhang ist eine Datenpanne. Melden Sie sie sofort, denn die Meldefrist an die Aufsichtsbehörde beträgt 72 Stunden.</p>' },
        ],
      },
    ],
    quiz: [
      { prompt: 'Ist eine E-Mail-Adresse ein personenbezogenes Datum?', options: ['Ja', 'Nein'], correct: 0, explanation: 'Sie lässt sich einer Person zuordnen.' },
      { prompt: 'Wie lange ist die Frist, eine Datenpanne der Behörde zu melden?', options: ['24 Stunden', '72 Stunden', '30 Tage'], correct: 1, explanation: 'Die DSGVO nennt 72 Stunden.' },
      { prompt: 'Was tun Sie bei einer Auskunftsanfrage?', options: ['Selbst beantworten', 'Sofort weiterleiten', 'Abwarten'], correct: 1, explanation: 'Die Frist läuft ab Eingang, deshalb sofort weiterleiten.' },
    ],
  },
  {
    title: 'KI-Grundlagen im Arbeitsalltag',
    description: 'KI-Werkzeuge sicher nutzen: Chancen, Grenzen und Regeln (Art. 4 KI-Verordnung).',
    category: 'ai_at_work',
    difficulty: 'beginner',
    topics: ['ki', 'künstliche intelligenz', 'prompts'],
    outcomes: ['Erklären, was generative KI ist', 'Gute Anweisungen (Prompts) schreiben', 'Keine vertraulichen Daten in öffentliche Werkzeuge eingeben'],
    modules: [
      {
        title: 'Verstehen',
        lessons: [
          { title: 'Was ist generative KI?', minutes: 4, body: '<p>Generative KI erzeugt Texte, Bilder oder Code aus Mustern in Trainingsdaten. Sie kann überzeugend klingen und trotzdem falsch liegen.</p>' },
          { title: 'Gute Prompts', minutes: 4, body: '<p>Nennen Sie Aufgabe, Zielgruppe und Länge. Prüfen Sie das Ergebnis immer selbst, bevor Sie es verwenden.</p>' },
        ],
      },
      {
        title: 'Regeln',
        lessons: [
          { title: 'Daten schützen', minutes: 3, body: '<p>Geben Sie keine Kundendaten, Passwörter oder Geschäftsgeheimnisse in öffentliche KI-Werkzeuge ein.</p>' },
          { title: 'Verantwortung', minutes: 3, body: '<p>Wer KI-Ergebnisse weitergibt, ist dafür verantwortlich. Kennzeichnen Sie KI-erstellte Inhalte, wenn Ihr Unternehmen das verlangt.</p>' },
        ],
      },
    ],
    quiz: [
      { prompt: 'Darf ein Kundenname in ein öffentliches KI-Werkzeug eingegeben werden?', options: ['Ja', 'Nein'], correct: 1, explanation: 'Personenbezogene Daten gehören nicht in öffentliche Werkzeuge.' },
      { prompt: 'Wer ist für einen KI-Text verantwortlich, den Sie versenden?', options: ['Das Werkzeug', 'Sie'], correct: 1, explanation: 'Die versendende Person trägt die Verantwortung.' },
      { prompt: 'Was gehört in einen guten Prompt?', options: ['Aufgabe, Zielgruppe, Länge', 'Nur ein Wort'], correct: 0, explanation: 'Klare Vorgaben liefern bessere Ergebnisse.' },
    ],
  },
  {
    title: 'Hygiene am Arbeitsplatz',
    description: 'Einfache Hygieneregeln für Büro, Küche und Lager.',
    category: 'safety',
    difficulty: 'beginner',
    topics: ['hygiene', 'infektionsschutz'],
    outcomes: ['Hände richtig waschen', 'Gemeinsam genutzte Flächen sauber halten', 'Bei Krankheit richtig handeln'],
    modules: [
      {
        title: 'Persönliche Hygiene',
        lessons: [
          { title: 'Händewaschen', minutes: 3, body: '<p>Waschen Sie die Hände mindestens 20 Sekunden mit Seife: vor dem Essen, nach der Toilette und nach dem Niesen.</p>' },
          { title: 'Husten und Niesen', minutes: 2, body: '<p>Husten und niesen Sie in die Armbeuge oder in ein Einwegtuch. Entsorgen Sie das Tuch sofort.</p>' },
        ],
      },
      {
        title: 'Gemeinsame Bereiche',
        lessons: [
          { title: 'Küche und Pausenraum', minutes: 3, body: '<p>Räumen Sie Geschirr weg, wischen Sie Flächen ab und entsorgen Sie Lebensmittel, die abgelaufen sind.</p>' },
          { title: 'Krank im Betrieb', minutes: 3, body: '<p>Wer krank ist, bleibt zu Hause und meldet sich bei der Führungskraft ab. So schützen Sie das Team.</p>' },
        ],
      },
    ],
    quiz: [
      { prompt: 'Wie lange waschen Sie die Hände mindestens?', options: ['5 Sekunden', '20 Sekunden', '2 Minuten'], correct: 1, explanation: '20 Sekunden mit Seife genügen.' },
      { prompt: 'Wohin husten Sie?', options: ['In die Hand', 'In die Armbeuge'], correct: 1, explanation: 'Die Armbeuge verteilt keine Keime auf Flächen.' },
      { prompt: 'Was tun Sie bei Fieber?', options: ['Normal arbeiten', 'Zu Hause bleiben und abmelden'], correct: 1, explanation: 'So stecken Sie niemanden an.' },
    ],
  },
  {
    title: 'Onboarding: Willkommen im Team',
    description: 'Die wichtigsten Regeln, Ansprechpersonen und Abläufe für die ersten Wochen.',
    category: 'hr_and_law',
    difficulty: 'beginner',
    topics: ['onboarding', 'einarbeitung', 'regeln'],
    outcomes: ['Die wichtigsten Ansprechpersonen kennen', 'Arbeitszeit und Abwesenheiten richtig melden', 'Wissen, wo Hilfe zu finden ist'],
    modules: [
      {
        title: 'Ankommen',
        lessons: [
          { title: 'Ihr Team und Ihre Ansprechpersonen', minutes: 3, body: '<p>Ihre Führungskraft, eine Einarbeitungspatin oder ein Einarbeitungspate und die Personalabteilung helfen Ihnen bei Fragen.</p>' },
          { title: 'Arbeitszeit und Abwesenheit', minutes: 3, body: '<p>Tragen Sie Arbeitszeiten ein und melden Sie Urlaub oder Krankheit rechtzeitig bei Ihrer Führungskraft.</p>' },
        ],
      },
      {
        title: 'Regeln im Unternehmen',
        lessons: [
          { title: 'Verhalten und Respekt', minutes: 3, body: '<p>Wir gehen respektvoll miteinander um. Diskriminierung und Belästigung werden nicht geduldet und können gemeldet werden.</p>' },
          { title: 'Pflichtschulungen', minutes: 2, body: '<p>In den ersten Wochen erhalten Sie weitere Pflichtschulungen, zum Beispiel zu Arbeitssicherheit und Datenschutz.</p>' },
        ],
      },
    ],
    quiz: [
      { prompt: 'Wen informieren Sie über eine Krankmeldung?', options: ['Ihre Führungskraft', 'Niemanden'], correct: 0, explanation: 'Die Führungskraft muss rechtzeitig Bescheid wissen.' },
      { prompt: 'Wird Belästigung im Unternehmen geduldet?', options: ['Ja', 'Nein'], correct: 1, explanation: 'Sie kann jederzeit gemeldet werden.' },
      { prompt: 'Wer hilft Ihnen bei Fragen am Anfang?', options: ['Führungskraft und Einarbeitungsperson', 'Niemand'], correct: 0, explanation: 'Fragen ist ausdrücklich erwünscht.' },
    ],
  },
];

export const CATALOG_ORG_NAME = 'SchulTask Catalog';

// Idempotent: a course that already exists (by title) is left as it is.
export async function seedCatalog(prisma: PrismaClient) {
  const org =
    (await prisma.organization.findFirst({ where: { isCatalog: true } })) ??
    (await prisma.organization.create({ data: { name: CATALOG_ORG_NAME, isCatalog: true, defaultLanguage: 'de' } }));
  const owner =
    (await prisma.user.findFirst({ where: { orgId: org.id } })) ??
    // Nobody can sign in as this user: the hash is not a valid bcrypt hash.
    (await prisma.user.create({ data: { orgId: org.id, email: 'catalog@schultask.invalid', name: 'SchulTask Catalog', passwordHash: '!', language: 'de' } }));

  for (const c of COURSES) {
    if (await prisma.course.findFirst({ where: { orgId: org.id, title: c.title } })) continue;
    await prisma.course.create({
      data: {
        orgId: org.id,
        createdBy: owner.id,
        title: c.title,
        description: c.description,
        status: 'published',
        publishedAt: new Date(),
        category: c.category,
        difficulty: c.difficulty,
        languages: ['de'],
        topicTags: c.topics,
        learningOutcomes: c.outcomes,
        licenseTerms: 'Sample content for development. Replace or have it checked by a specialist before release.',
        reviewedOn: new Date(),
        modules: {
          create: c.modules.map((m, mi) => ({
            title: m.title,
            sortOrder: mi,
            lessons: {
              create: [
                ...m.lessons.map((l, li) => ({
                  title: l.title,
                  sortOrder: li,
                  durationMinutes: l.minutes,
                  blocks: { create: [{ type: 'text' as const, contentJson: { body: l.body }, sortOrder: 0 }] },
                })),
                ...(mi === c.modules.length - 1
                  ? [
                      {
                        title: 'Abschlusstest',
                        sortOrder: 99,
                        durationMinutes: 4,
                        blocks: {
                          create: [
                            {
                              type: 'quiz' as const,
                              sortOrder: 0,
                              contentJson: {
                                passingScorePct: 70,
                                questions: c.quiz.map((q, qi) => ({
                                  id: `q_${qi + 1}`,
                                  type: 'single',
                                  prompt: q.prompt,
                                  options: q.options.map((text, oi) => ({ id: String.fromCharCode(97 + oi), text })),
                                  correctOptionId: String.fromCharCode(97 + q.correct),
                                  explanation: q.explanation,
                                })),
                              },
                            },
                          ],
                        },
                      },
                    ]
                  : []),
              ],
            },
          })),
        },
      },
    });
  }
  console.log(`Seeded catalog courses (${COURSES.length})`);
}
