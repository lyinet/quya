export const pianoRollCopy = {
  en: {
    title: 'Melody · Piano roll', add: 'Add note', remove: 'Delete note', note: 'Note', beats: 'Beats',
    down: 'Melody −1 semitone', up: 'Melody +1 semitone', snap: 'Quantize to beats', extend: 'Show 16 more beats',
    help: 'Click an empty cell to add a note. Drag its center to move it or either edge to resize. Each beat has four steps. Save the draft to keep the melody.',
    keys: 'Arrow keys move a note. Use Shift with ← or → for the start and Alt for the end. Delete removes it.',
    invalid: 'Keep notes within the grid and at least one step long. Notes cannot overlap.',
    collision: 'Rounding to whole beats would overlap notes. Move them apart first.',
    range: 'Transposing would exceed MIDI pitches 0–127.', full: 'The track holds up to 512 notes.',
  },
  zh: {
    title: '旋律 · 钢琴卷帘', add: '添加音符', remove: '删除音符', note: '音符', beats: '拍',
    down: '旋律降半音', up: '旋律升半音', snap: '量化到拍', extend: '再显示 16 拍',
    help: '点击网格空白处添加音符。拖动音符中间改变音高和时间，拖动两端调整起止。每拍四格，保存草稿即可保留旋律。',
    keys: '方向键移动音符。按住 Shift 配合左右键调整起点，按住 Alt 调整终点。Delete 删除音符。',
    invalid: '音符应在网格内，至少占一格，且不能重叠。',
    collision: '量化到整拍会使音符重叠，请先拉开间距。',
    range: '移调会超出 MIDI 音高范围 0–127。', full: '旋律轨道最多容纳 512 个音符。',
  },
  'zh-Hant': {
    title: '旋律 · 鋼琴捲簾', add: '加入音符', remove: '刪除音符', note: '音符', beats: '拍',
    down: '旋律降半音', up: '旋律升半音', snap: '量化到拍', extend: '再顯示 16 拍',
    help: '點選網格空白處加入音符。拖曳音符中間改變音高和時間，拖曳兩端調整起訖。每拍四格，儲存草稿即可保留旋律。',
    keys: '方向鍵移動音符。按住 Shift 配合左右鍵調整起點，按住 Alt 調整終點。Delete 刪除音符。',
    invalid: '音符應在網格內，至少佔一格，且不能重疊。',
    collision: '量化到整拍會使音符重疊，請先拉開間距。',
    range: '移調會超出 MIDI 音高範圍 0–127。', full: '旋律音軌最多可容納 512 個音符。',
  },
}
