import React from 'react'

export function revealAssessmentForImport(expanded: boolean, expand: () => void, openImport: () => void) {
  if (!expanded) expand()
  openImport()
}

export function AssessmentPanelControls({ expanded, onToggle, onImport }: { expanded: boolean; onToggle: () => void; onImport: () => void }) {
  return <div className="assessment-panel-actions">
    <button className="assessment-collapse-button" type="button" aria-expanded={expanded} onClick={onToggle}>
      {expanded ? '收起测评 ⌃' : '展开测评 ⌄'}
    </button>
    <button className="secondary-button small" type="button" onClick={onImport}>导入测评</button>
  </div>
}
