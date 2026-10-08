import { Injectable } from '@nestjs/common';
import * as path from 'path';
import archiver from 'archiver';
import { CoursesService } from '../courses/courses.service';
import { StorageService } from '../storage/storage.service';
import { AppAbility } from '../casl/casl-ability.factory';
import { buildImsManifest } from './scorm/manifest';

const TEMPLATES_DIR = path.join(__dirname, 'scorm', 'templates');
const STATIC_TEMPLATE_FILES = ['index.html', 'player.js', 'player.css', 'scorm-api-wrapper.js', 'purify.min.js'];

type BlockRow = {
  id: string;
  type: string;
  contentUrl: string | null;
  contentKey: string | null;
  contentJson: unknown;
};

type LessonRow = {
  id: string;
  title: string;
  blocks: BlockRow[];
};

function textBody(contentJson: unknown): string {
  if (contentJson && typeof contentJson === 'object' && 'body' in contentJson) {
    const body = (contentJson as { body?: unknown }).body;
    return typeof body === 'string' ? body : '';
  }
  return '';
}

function quizFields(contentJson: unknown): { questions: unknown[]; passingScorePct?: number } {
  if (contentJson && typeof contentJson === 'object' && 'questions' in contentJson) {
    const json = contentJson as { questions?: unknown; passingScorePct?: unknown };
    return {
      questions: Array.isArray(json.questions) ? json.questions : [],
      passingScorePct: typeof json.passingScorePct === 'number' ? json.passingScorePct : undefined,
    };
  }
  return { questions: [] };
}

@Injectable()
export class ExportService {
  constructor(
    private readonly courses: CoursesService,
    private readonly storage: StorageService,
  ) {}

  // Builds the SCORM 1.2 zip on the fly and returns it as a stream, never
  // touching disk — same "stream straight through" shape as
  // CoursesService.getThumbnailStream, just producing an archive instead of
  // passing an existing object through.
  async buildScorm12Package(ability: AppAbility, courseId: string) {
    const course = await this.courses.findOne(ability, courseId);

    const assetFiles: string[] = [];
    const assetSources: { key: string; name: string }[] = [];

    const courseData = {
      id: course.id,
      title: course.title,
      description: course.description,
      modules: course.modules.map((module) => ({
        id: module.id,
        title: module.title,
        lessons: (module.lessons as LessonRow[]).map((lesson) => ({
          id: lesson.id,
          title: lesson.title,
          blocks: lesson.blocks.map((block) => {
            const base = { id: block.id, type: block.type };

            if (block.type === 'text') {
              return { ...base, body: textBody(block.contentJson) };
            }
            if (block.type === 'quiz') {
              return { ...base, ...quizFields(block.contentJson) };
            }
            if ((block.type === 'image' || block.type === 'video') && block.contentKey) {
              const filename = block.contentKey.split('/').pop() ?? 'asset';
              const assetPath = `assets/${block.id}/${filename}`;
              assetFiles.push(assetPath);
              assetSources.push({ key: block.contentKey, name: assetPath });
              return { ...base, assetPath, contentUrl: block.contentUrl ?? undefined };
            }
            return { ...base, contentUrl: block.contentUrl ?? undefined };
          }),
        })),
      })),
    };

    const archive = archiver('zip', { zlib: { level: 9 } });

    for (const file of STATIC_TEMPLATE_FILES) {
      archive.file(path.join(TEMPLATES_DIR, file), { name: file });
    }
    archive.append(`window.COURSE_DATA = ${JSON.stringify(courseData)};\n`, { name: 'course-data.js' });
    archive.append(buildImsManifest(course.id, course.title, assetFiles), { name: 'imsmanifest.xml' });

    for (const asset of assetSources) {
      const stream = await this.storage.getObjectStream(asset.key);
      archive.append(stream, { name: asset.name });
    }

    // Not awaited: finalize() flushes queued entries as the returned stream
    // is consumed by the controller (archive.pipe(res)), it doesn't need to
    // fully materialize the zip in memory first.
    void archive.finalize();

    const filename = `${course.title.replace(/[^a-zA-Z0-9-_ ]/g, '').trim() || 'course'}-scorm12.zip`;
    return { archive, filename };
  }
}
