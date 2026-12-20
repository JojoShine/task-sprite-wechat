import plusWhite from '../../../assets/task-sprite/icons/plus-white.png'
import { journalIcons } from './journal-icon-assets'
import tasksActive from '../../../assets/task-sprite/icons/tasks-active.png'
import statisticsActive from '../../../assets/task-sprite/icons/statistics-active.png'
import reportsActive from '../../../assets/task-sprite/icons/reports-active.png'
import syncWhite from '../../../assets/task-sprite/icons/sync-white.png'
import asset0 from '../../../assets/task-sprite/icons/tasks-ink.png'
import asset1 from '../../../assets/task-sprite/icons/tasks-green.png'
import asset2 from '../../../assets/task-sprite/icons/tasks-muted.png'
import asset3 from '../../../assets/task-sprite/icons/statistics-ink.png'
import asset4 from '../../../assets/task-sprite/icons/statistics-green.png'
import asset5 from '../../../assets/task-sprite/icons/statistics-muted.png'
import asset6 from '../../../assets/task-sprite/icons/reports-ink.png'
import asset7 from '../../../assets/task-sprite/icons/reports-green.png'
import asset8 from '../../../assets/task-sprite/icons/reports-muted.png'
import asset9 from '../../../assets/task-sprite/icons/play-ink.png'
import asset10 from '../../../assets/task-sprite/icons/play-muted.png'
import asset11 from '../../../assets/task-sprite/icons/check-ink.png'
import asset12 from '../../../assets/task-sprite/icons/check-white.png'
import asset13 from '../../../assets/task-sprite/icons/edit-ink.png'
import asset14 from '../../../assets/task-sprite/icons/edit-muted.png'
import asset15 from '../../../assets/task-sprite/icons/calendar-ink.png'
import asset16 from '../../../assets/task-sprite/icons/clock-ink.png'
import asset17 from '../../../assets/task-sprite/icons/clock-muted.png'
import asset18 from '../../../assets/task-sprite/icons/left-ink.png'
import asset19 from '../../../assets/task-sprite/icons/left-muted.png'
import asset20 from '../../../assets/task-sprite/icons/right-ink.png'
import asset21 from '../../../assets/task-sprite/icons/right-green.png'
import asset22 from '../../../assets/task-sprite/icons/right-muted.png'
import asset23 from '../../../assets/task-sprite/icons/plus-ink.png'
import asset24 from '../../../assets/task-sprite/icons/plus-green.png'
import asset25 from '../../../assets/task-sprite/icons/sync-ink.png'
import asset26 from '../../../assets/task-sprite/icons/sync-green.png'
import asset27 from '../../../assets/task-sprite/icons/copy-ink.png'
import asset28 from '../../../assets/task-sprite/icons/copy-white.png'
import asset29 from '../../../assets/task-sprite/icons/computer-ink.png'
import asset30 from '../../../assets/task-sprite/icons/computer-green.png'
import asset31 from '../../../assets/task-sprite/icons/computer-muted.png'
import asset32 from '../../../assets/task-sprite/icons/close-ink.png'
import asset33 from '../../../assets/task-sprite/icons/close-muted.png'
import asset34 from '../../../assets/task-sprite/icons/morning-ink.png'
import asset35 from '../../../assets/task-sprite/icons/morning-green.png'
import asset36 from '../../../assets/task-sprite/icons/morning-white.png'
import asset37 from '../../../assets/task-sprite/icons/afternoon-ink.png'
import asset38 from '../../../assets/task-sprite/icons/afternoon-green.png'
import asset39 from '../../../assets/task-sprite/icons/afternoon-white.png'
import asset40 from '../../../assets/task-sprite/icons/square-ink.png'
import asset41 from '../../../assets/task-sprite/icons/square-muted.png'
import asset42 from '../../../assets/task-sprite/icons/selected-ink.png'
import asset43 from '../../../assets/task-sprite/icons/selected-green.png'
export const iconAssets:Record<keyof typeof journalIcons|'tasks'|'statistics'|'reports'|'play'|'check'|'edit'|'calendar'|'clock'|'left'|'right'|'plus'|'sync'|'copy'|'computer'|'close'|'morning'|'afternoon'|'square'|'selected',{ink:string;active?:string}&Partial<Record<'ink'|'muted'|'green'|'white'|'danger',string>>>={
...journalIcons,
tasks:{active:tasksActive,ink:asset0,green:asset1,muted:asset2,},
statistics:{active:statisticsActive,ink:asset3,green:asset4,muted:asset5,},
reports:{active:reportsActive,ink:asset6,green:asset7,muted:asset8,},
play:{ink:asset9,muted:asset10,},
check:{ink:asset11,white:asset12,},
edit:{ink:asset13,muted:asset14,},
calendar:{ink:asset15,},
clock:{ink:asset16,muted:asset17,},
left:{ink:asset18,muted:asset19,},
right:{ink:asset20,green:asset21,muted:asset22,},
plus:{ink:asset23,green:asset24,white:plusWhite,},
sync:{ink:asset25,green:asset26,white:syncWhite,},
copy:{ink:asset27,white:asset28,},
computer:{ink:asset29,green:asset30,muted:asset31,},
close:{ink:asset32,muted:asset33,},
morning:{ink:asset34,green:asset35,white:asset36,},
afternoon:{ink:asset37,green:asset38,white:asset39,},
square:{ink:asset40,muted:asset41,},
selected:{ink:asset42,green:asset43,},
}
