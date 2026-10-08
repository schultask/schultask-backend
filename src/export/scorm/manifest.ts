// SCORM 1.2 single-SCO manifest. Deliberately one <item> pointing at one
// <resource> (index.html) rather than one item per module/lesson — modeling
// each lesson as its own SCO would pull in SCORM sequencing (imsss in
// 2004, or LMS-provided nav chrome in 1.2) just to move between them, for
// no real payoff here. A single SCO that renders the whole outline itself
// and reports one aggregate cmi.core.lesson_status is fully valid SCORM
// 1.2 and is what most non-authoring-tool exporters actually produce.
function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function buildImsManifest(courseId: string, title: string, assetFiles: string[]): string {
  // Course ids are UUIDs already, but a SCORM identifier attribute still
  // can't contain characters a UUID happens not to have anyway — this is
  // just making that assumption explicit rather than relying on it silently.
  const safeId = courseId.replace(/[^a-zA-Z0-9-]/g, '');
  const staticFiles = ['index.html', 'player.js', 'player.css', 'scorm-api-wrapper.js', 'purify.min.js', 'course-data.js'];
  const fileEntries = [...staticFiles, ...assetFiles]
    .map((f) => `      <file href="${escapeXml(f)}" />`)
    .join('\n');

  return `<?xml version="1.0" standalone="no" ?>
<manifest identifier="SCHULTASK-${safeId}" version="1.0"
  xmlns="http://www.imsproject.org/xsd/imscp_rootv1p1p2"
  xmlns:adlcp="http://www.adlnet.org/xsd/adlcp_rootv1p2"
  xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
  xsi:schemaLocation="http://www.imsproject.org/xsd/imscp_rootv1p1p2 imscp_rootv1p1p2.xsd
                      http://www.adlnet.org/xsd/adlcp_rootv1p2 adlcp_rootv1p2.xsd">
  <metadata>
    <schema>ADL SCORM</schema>
    <schemaversion>1.2</schemaversion>
  </metadata>
  <organizations default="SCHULTASK-ORG-${safeId}">
    <organization identifier="SCHULTASK-ORG-${safeId}">
      <title>${escapeXml(title)}</title>
      <item identifier="ITEM-1" identifierref="RES-1">
        <title>${escapeXml(title)}</title>
      </item>
    </organization>
  </organizations>
  <resources>
    <resource identifier="RES-1" type="webcontent" adlcp:scormtype="sco" href="index.html">
${fileEntries}
    </resource>
  </resources>
</manifest>
`;
}
