/**
 * Copyright (c) 2026 The OpenDesk Team
 * OpenDesk is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at: http://license.coscl.org.cn/MulanPSL2
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */

import { enUs as toolNames } from '../../../../locale/en-us.js';

export const enUs: Record<string, string> = {
    'app.name': 'Automation',
    'app.subtitle': 'Run tasks on a schedule, and keep every run here for review.',

    // ========== 通用 ==========
    'renderer.todo.common.create': 'Create',
    'renderer.todo.common.save': 'Save',
    'renderer.todo.common.cancel': 'Cancel',

    // ========== 状态 / 触发类型 ==========
    'status.enabled': 'Enabled',
    'status.disabled': 'Disabled',
    'trigger.summary.manual': 'Manual trigger',
    'trigger.summary.scheduled': 'Scheduled',
    'trigger.summary.cron': 'Recurring',
    'trigger.summary.unknown': 'Unknown',

    'date.format.monthDayTime': '${monthName} ${day}, ${time}',
    'date.format.monthYear': '${monthName} ${year}',
    'date.format.fullTime': '${monthName} ${day}, ${year} ${time}',

    // ========== 执行频率描述 ==========
    'date.month.1': 'Jan',
    'date.month.2': 'Feb',
    'date.month.3': 'Mar',
    'date.month.4': 'Apr',
    'date.month.5': 'May',
    'date.month.6': 'Jun',
    'date.month.7': 'Jul',
    'date.month.8': 'Aug',
    'date.month.9': 'Sep',
    'date.month.10': 'Oct',
    'date.month.11': 'Nov',
    'date.month.12': 'Dec',
    'date.dow.0': 'Sun',
    'date.dow.1': 'Mon',
    'date.dow.2': 'Tue',
    'date.dow.3': 'Wed',
    'date.dow.4': 'Thu',
    'date.dow.5': 'Fri',
    'date.dow.6': 'Sat',
    'common.recurrence.legacy': 'Saved advanced rule',
    'recurrence.desc.daily': 'Daily at ${time}',
    'recurrence.desc.weekly': 'Every ${days} at ${time}',
    'recurrence.desc.biweekly': 'Every other week on ${days} at ${time} (starting week: ${anchorDate})',
    'recurrence.desc.monthly': 'Day ${day} of every month at ${time}',
    'recurrence.desc.yearly': 'Every ${month} ${day} at ${time}',
    'recurrence.desc.monthlyMultiple': 'Days ${days} of every month at ${time}',
    'recurrence.desc.yearlyMultiple': 'Every ${months}, on days ${days} at ${time}',
    'recurrence.desc.interval': 'Every ${value} ${unit}',
    'recurrence.desc.intervalWeekday': 'Every ${value} ${unit}, on ${days}',
    'recurrence.desc.intervalDaily': 'Every ${value} day(s) at ${time}',
    'recurrence.desc.intervalWeekly': 'Every ${value} week(s) on ${days} at ${time}',
    'recurrence.desc.intervalMonthly': 'Every ${value} month(s), on days ${days} at ${time}',
    'recurrence.desc.intervalYearly': 'Every ${value} year(s), in ${months}, on days ${days} at ${time}',
    'recurrence.desc.intervalUnit.hour': 'hour(s)',
    'recurrence.desc.intervalUnit.day': 'day(s)',
    'recurrence.desc.intervalUnit.week': 'week(s)',
    'recurrence.desc.intervalUnit.month': 'month(s)',
    'recurrence.desc.intervalUnit.year': 'year(s)',
    'recurrence.desc.everyMinute': 'Every minute',
    'recurrence.desc.everyMinutes': 'Every ${minutes} minutes',
    'recurrence.desc.hourly': 'Every hour at minute ${minute}',
    'recurrence.desc.everyHours': 'Every ${hours} hours at minute ${minute}',
    'recurrence.desc.separator': ', ',

    // ========== Renderer：主界面 ==========
    'renderer.todo.quickAdd': 'Quick Create',
    'renderer.todo.quickAddPromptText': 'Tell AI what to do and when to do it.',

    // ========== Renderer：卡片 ==========

    // ========== Renderer：详情 ==========
    'renderer.todo.detail.attr.cronExpression': 'Cron expression',

    // ========== Renderer：编辑表单 ==========
    'renderer.todo.edit.newTitle': 'New Task',
    'renderer.todo.edit.editTitle': 'Edit Task',
    'renderer.todo.edit.labelTitle': 'Title',
    'renderer.todo.edit.placeholderTitle': 'Task title',
    'renderer.todo.edit.labelContent': 'Content',
    'renderer.todo.edit.placeholderContent': 'Detailed task instructions to send to the Agent...',
    'renderer.todo.edit.labelStatus': 'Status',
    'renderer.todo.edit.labelTriggerType': 'Trigger type',
    'renderer.todo.edit.triggerType.scheduled': 'Scheduled',
    'renderer.todo.edit.triggerType.event': 'Event-triggered',

    'renderer.todo.frequency.label': 'Frequency',
    'renderer.todo.frequency.periodTab': 'Period',
    'renderer.todo.frequency.intervalTab': 'Interval',
    'renderer.todo.frequency.cronTab': 'Cron',
    'renderer.todo.frequency.nextRun': 'Next execution: ${time}',
    'renderer.todo.frequency.nextRunNone': 'No future execution',
    'renderer.todo.frequency.nextRunDisabled': 'Disabled',
    'renderer.todo.frequency.period.once': 'Once',
    'renderer.todo.frequency.period.daily': 'Daily',
    'renderer.todo.frequency.period.weekly': 'Weekly',
    'renderer.todo.frequency.period.biweekly': 'Every two weeks',
    'renderer.todo.frequency.period.monthly': 'Monthly',
    'renderer.todo.frequency.period.yearly': 'Yearly',
    'renderer.todo.frequency.weekdays': 'Days of the week',
    'renderer.todo.frequency.everyWeek': 'Every week on',
    'renderer.todo.frequency.every': 'Every',
    'renderer.todo.frequency.intervalSuffix': 'hour(s)',
    'renderer.todo.frequency.intervalOn': 'Weekdays (optional)',
    'renderer.todo.frequency.intervalUnitLabel': 'Interval unit',
    'renderer.todo.frequency.intervalValueLabel': 'Interval value',
    'renderer.todo.frequency.intervalUnit.hour': 'hour(s)',
    'renderer.todo.frequency.intervalUnit.day': 'day(s)',
    'renderer.todo.frequency.intervalUnit.week': 'week(s)',
    'renderer.todo.frequency.intervalUnit.month': 'month(s)',
    'renderer.todo.frequency.intervalUnit.year': 'year(s)',
    'renderer.todo.frequency.minutes': 'Minutes',
    'renderer.todo.frequency.hours': 'Hours',
    'renderer.todo.frequency.selectDays': 'Select days',
    'renderer.todo.frequency.back': 'Back to frequencies',
    'renderer.todo.frequency.backMonths': 'Back to months',
    'renderer.todo.frequency.removeDay': 'Remove ${day}',
    'renderer.todo.frequency.selectDates': 'Select dates',
    'renderer.todo.frequency.selectMonths': 'Select months',
    'renderer.todo.frequency.removeDate': 'Remove day ${day}',
    'renderer.todo.frequency.removeMonth': 'Remove ${month}',
    'renderer.todo.frequency.selectAllDates': 'Select all dates',
    'renderer.todo.frequency.selectAllMonths': 'Select all months',
    'renderer.todo.frequency.anchorWeek': 'Starting week',
    'renderer.todo.frequency.anchorWeekHint':
        'The week containing this date is the first active week. Run every other week afterward. Weeks start on Monday.',
    'renderer.todo.frequency.month': 'Month',
    'renderer.todo.frequency.day': 'Day',
    'renderer.todo.frequency.time': 'Run at',
    'renderer.todo.frequency.legacy': 'Saved advanced rule',
    'renderer.todo.frequency.legacyHint':
        'This task uses an existing advanced rule. Editing other fields preserves its schedule.',
    'renderer.todo.frequency.replaceLegacy': 'Set a new frequency',
    'renderer.todo.frequency.invalid':
        'Complete the frequency settings and select at least one weekday, date or month for the chosen mode. Use a valid local time, positive integer interval and valid unit.',
    'renderer.todo.frequency.missingDate': 'Months without the selected date are skipped.',
    'renderer.todo.frequency.openOptions': 'Open weekday options',
    'renderer.todo.frequency.selectAll': 'Select all days',

    'renderer.todo.edit.labelWorkspace': 'Workspace',
    'renderer.todo.edit.labelModel': 'Model',
    'renderer.todo.edit.labelDeliver': 'Deliver to',
    'renderer.todo.edit.deliverDefault': 'Default',
    'renderer.todo.edit.deliverHint': 'Task replies will be delivered to the selected channel automatically',
    'renderer.todo.edit.saving': 'Saving...',
    'renderer.todo.edit.retry': 'Retry',

    // ========== Renderer: timezone ==========
    'renderer.todo.timezone.label': 'Timezone',
    'renderer.todo.timezone.hint':
        'Runs at local time in the selected timezone. New tasks default to the system timezone.',
    'renderer.todo.timezone.legacyHint':
        'Shown in the selected timezone. The original schedule is kept unless you change the frequency.',
    'renderer.todo.timezone.beijing': '${timezone} (Beijing time)',
    'renderer.todo.timezone.system': '${timezone} · System timezone',
    'renderer.todo.timezone.nonexistent':
        'The entered date or time does not exist in ${timezone}. Choose another time.',

    // ========== Renderer: model picker ==========
    'renderer.todo.model.globalDefault': 'Global default model',
    'renderer.todo.model.noDefault': 'No default model configured',
    'renderer.todo.model.unavailable': 'Model unavailable (saved selection retained)',
    'renderer.todo.model.hint': 'Follows the global default',
    'renderer.todo.edit.fixed': 'Fixed for this task',

    // ========== Renderer：工作空间 ==========
    'renderer.todo.workspace.default': 'Default workspace',
    'renderer.todo.workspace.isolatedName': 'Task-isolated workspace',
    'renderer.todo.workspace.isolated': 'Create a workspace for this task',
    'renderer.todo.workspace.recent': 'Recent workspaces',
    'renderer.todo.workspace.other': 'Other location...',
    'renderer.todo.workspace.hintDefault': 'Follows the global default',
    'renderer.todo.workspace.hintIsolated':
        'The folder is created automatically on the first run and reused on later runs.',

    // ========== Renderer：投递目标 ==========
    'renderer.todo.deliver.noContacts': ' (no contacts yet; message this channel first)',
    'renderer.todo.deliver.groupHint': 'group',

    // ========== Renderer：日期时间选择器 ==========
    'renderer.todo.datetime.triggerTime': 'Trigger time',
    'renderer.todo.datetime.time': 'Time',
    'renderer.todo.datetime.today': 'Today',
    'renderer.todo.datetime.confirm': 'OK',
    'renderer.todo.datetime.placeholder': 'Click to pick a date and time',
    'renderer.todo.datetime.weekday.1': 'Mon',
    'renderer.todo.datetime.weekday.2': 'Tue',
    'renderer.todo.datetime.weekday.3': 'Wed',
    'renderer.todo.datetime.weekday.4': 'Thu',
    'renderer.todo.datetime.weekday.5': 'Fri',
    'renderer.todo.datetime.weekday.6': 'Sat',
    'renderer.todo.datetime.weekday.7': 'Sun',

    // ========== Renderer：Cron 构建器 ==========
    'renderer.todo.cron.domOption': 'Day ${day}',
    'renderer.todo.cron.customPlaceholder': 'e.g. 0 9 * * 1-5 (9 AM on weekdays, selected timezone)',
    'renderer.todo.cron.helpText': 'What is a cron expression?',

    // ========== Renderer：事件选择器 ==========
    'renderer.todo.event.bundleLabel': 'Event source app',
    'renderer.todo.event.selectBundle': 'Select an app...',
    'renderer.todo.event.nameLabel': 'Event name',
    'renderer.todo.event.selectBundleFirst': 'Select an app first...',
    'renderer.todo.event.noEvents': 'This app has no registered events',
    'renderer.todo.event.selectEvent': 'Select an event...',
    'renderer.todo.event.selectRequired': 'Select the source app and event name to trigger.',

    // ========== Renderer：删除确认 / 立即执行 ==========

    // ========== 工具卡片（GUI / CLI 渲染） ==========
    'tool.getCurrentTime.name': 'Get Current Time',
    'tool.getCurrentTime.labelUtc': 'UTC time',
    'tool.getCurrentTime.labelLocal': 'Local time',
    'tool.getCurrentTime.labelTimezone': 'Timezone',
    'tool.getCurrentTime.labelTimestamp': 'Timestamp',
    'tool.todoWrite.cardTitle.create': 'Plan tasks',
    'tool.todoWrite.cardTitle.update': 'Update task plan',
    'tool.todoWrite.cardDisabled': 'Task plan disabled',
    'tool.todoWrite.itemsCount': '${count} items',
    'tool.todoWrite.cliSummary': '${total} tasks',
    'tool.todoWrite.cliEnabled': '${count} enabled',
    'tool.todoWrite.cliDisabled': '${count} disabled',
    'tool.todoWrite.cliAllCompleted': 'All todos completed!',
    'tool.card.add': 'Add automation task',
    'tool.card.update': 'Update automation task',
    'tool.card.success': 'Success',
    'tool.card.successWithId': 'Success (ID: ${id}...)',
    'tool.cli.label.title': 'Title: ',
    'tool.cli.label.content': 'Content: ',
    'tool.cli.label.trigger': 'Trigger: ',
    'tool.cli.add.successWithId': 'Todo added, ID: ',
    'tool.cli.add.deliveredTo': 'Delivered to: ',
    'tool.cli.add.success': 'Todo added!',
    'tool.cli.add.cardTitle': toolNames['tools.addGlobalTodo.name'],
    'tool.cli.update.field.title': 'Title',
    'tool.cli.update.field.content': 'Content',
    'tool.cli.update.field.enabled': 'Enabled state',
    'tool.cli.update.field.priority': 'Priority',
    'tool.cli.update.field.category': 'Category',
    'tool.cli.update.field.trigger': 'Trigger',
    'tool.cli.update.field.removeTrigger': 'Remove trigger',
    'tool.cli.update.updated': 'Updated: ',
    'tool.cli.update.success': 'Todo updated!',
    'tool.cli.update.cardTitle': toolNames['tools.updateGlobalTodo.name'],
    'tool.cli.list.loading': 'Loading...',
    'tool.cli.list.empty': 'No global todos',
    'tool.cli.list.found': 'Found ${count} global todos:',
    'tool.cli.list.more': '... and ${count} more',
    'tool.cli.list.success': 'Todo list fetched',
    'tool.cli.list.cardTitle': 'Global Todo List',
    'tool.cli.delete.success': 'Todo deleted!',
    'tool.cli.delete.cardTitle': toolNames['tools.deleteGlobalTodo.name'],
    'tool.cli.events.cardTitle': 'Fetch App Event List',
    'tool.deliverTargets.empty': 'No message channels available. Connect a channel plugin first.',
    'tool.deliverTargets.online': 'online',
    'tool.deliverTargets.offline': 'offline',
    'tool.deliverTargets.noContacts': 'No contacts yet; message this channel first.',
    'tool.deliverTargets.group': 'group chat',
    'tool.deliverTargets.private': 'direct chat',
    'tool.events.errorNoRegistry': 'Error: ApplicationRegistry not found; unable to list available events',

    // ========== 应用事件描述（GUI 事件选择器 + getSupportedEvents 工具） ==========
    'appEvent.globalTodosUpdated': 'Global todo list updated; fired when a todo is added, deleted or updated',
    'appEvent.taskTodosUpdated':
        'Task-level todos updated; fired when the Agent creates, updates or clears a task plan via TodoWrite. ' +
        'Args: { taskId, todos }, where todos is the latest task-level todo list',

    // ========== 工具校验错误 ==========
    'error.recurrenceInvalid': 'Invalid frequency. Check the settings.',
    'error.cronInvalid': 'Enter a valid Cron expression.',
    'error.recurrenceNoNext': 'No execution time is possible with these settings. Adjust the dates or interval.',
    'error.recurrenceWeekdaysRequired': 'Choose execution weekdays.',
    'error.recurrenceMonthsRequired': 'Choose months.',
    'error.recurrenceDaysRequired': 'Choose dates.',
    'error.recurrenceTimeRequired': 'Choose a valid execution time.',
    'error.recurrenceIntervalValue': 'Enter a whole number from 1 to ${max} for the interval.',
    'error.recurrenceIntervalUnit': 'Choose an interval unit.',
    'error.recurrenceAnchorDateInvalid': 'Choose a valid starting date.',
    'error.recurrenceAnchorAtInvalid': 'Choose a valid start time.',
    'error.recurrenceDateImpossible': 'These dates do not occur in the selected months. Adjust the months or dates.',
    'error.timezoneInvalid': 'Invalid timezone: ${timezone}. Use a valid IANA timezone, for example Asia/Shanghai.',
    'error.workspaceEmpty': 'workspace cannot be empty; omit the field if no workspace is needed',
    'error.workspaceNotAbsolute': 'workspace must be an absolute path, got: "${workspace}"',
    'error.triggerInvalid':
        'Invalid trigger format: ${message}. The trigger should be an object, e.g.: {"type": "scheduled", "triggerAt": "2026-03-01T01:00:00Z"}',
    'error.triggerAtMustUtc':
        'The triggerAt of a scheduled trigger must be a UTC time (ending with Z), got: "${triggerAt}". ' +
        'Use the getCurrentTime tool to get the current UTC time and compute the target time from it. ' +
        'For example: local time 2026-03-01 09:00 (UTC+8) should be converted to "2026-03-01T01:00:00Z"',
    'error.triggerAtInvalidDate':
        'Invalid date format: "${triggerAt}". Use ISO 8601 UTC format, e.g. "2026-03-01T01:00:00Z"',

    // ========== Application assistant & triggered tasks ==========
    'agent.instruct':
        'You are the automation assistant. You help the user view and manage automation tasks. This page shows all automation tasks (scheduled, recurring and event-triggered). You can manage global todos with tools such as addGlobalTodo / updateGlobalTodo / deleteGlobalTodo / listGlobalTodos.',
    'trigger.message.template':
        '\nPlease execute the following global todo:\n\n- Todo ID: ${todoId}\n- Todo title: ${todoTitle}\n- Trigger type: ${todoTrigger}\n\nThe next user message contains the task instructions.\n\nNotes\n---\n1. This message was created automatically by the todo manager. Focus your reply on completing the task specified by the user in the todo;\n2. All todo information has already been provided to you. Do not try to fetch more details about the todo, and you do **not** need to mark it as completed;\n3. If a recurring todo cannot be completed successfully, review its past execution history. If it has failed too many times, remind the user to cancel it;\n',
    'renderer.todo.delete.message': 'Delete task "<b>${title}</b>"? This cannot be undone.',
    'center.archive': 'Archived',
    'center.noAutoTrigger': 'No longer runs automatically',
    'center.config': 'Task configuration',
    'center.schedule': 'Schedule',
    'center.local': 'OpenDesk only',
    'center.next': 'Next run　${time}',
    'center.disabledHint': 'Schedule disabled',
    'center.wait': 'Waiting for events',
    'center.waitingToRun': 'Waiting to run',
    'center.nextUnavailable': 'Next run unavailable',
    'center.taskList': 'Tasks',
    'center.newTask': 'New',
    'center.switch': 'Switch task',
    'center.readOnly': 'Built-in · Read only',
    'center.memoryTrigger': 'After 10 min of chat inactivity',
    'center.memoryBody': 'Organize and update long-term memory',
    'center.sort': 'Sort by',
    'center.created': 'Date created',
    'center.recent': 'Last run',
    'center.event.skillmgr.analysisStatusChanged': 'When analysis status changes',
    'center.event.skillmgr.skillsChanged': 'When the skill list changes',
    'center.event.acpmgr.agentsUpdated': 'When ACP agent profiles change',
    'center.event.appmgr.appUpdated': 'When an app finishes updating',
    'center.event.workflowMgr.runUpdated': 'When a workflow run changes status',
    'center.event.workflowMgr.runSelected': 'When the selected workflow run changes',
    'center.event.modelcapsule.serviceStateChanged': 'When the local model service changes status',
    'center.event.modelcapsule.modelsChanged': 'When local models or their installation status change',
    'center.event.modelcapsule.installProgress': 'When model download or installation progress changes',
    'center.event.devicemgr.device:connected': 'When a device connects to the gateway',
    'center.event.devicemgr.device:disconnected': 'When a device disconnects from the gateway',
    'center.event.devicemgr.device:pairing-requested': 'When a device requests pairing',
    'center.event.devicemgr.device:command-result': 'When a device command finishes',
    'center.event.benchmark.datasetsChanged': 'When the benchmark dataset list changes',
    'center.event.benchmark.downloadsChanged': 'When dataset download progress changes',
    'center.event.benchmark.runsChanged': 'When a benchmark run changes status',
    'center.event.benchmark.registriesChanged': 'When benchmark dataset registries change',
    'center.event.mailbox.newEmailCountsUpdated': 'When the unread email count changes',
    'center.event.mailbox.emailListUpdated': 'When the email list updates',
    'center.event.mailbox.accountsUpdated': 'When email accounts change',
    'center.event.filemgr.onStatusChanged': 'When the file system changes',
    'renderer.todo.templatesTitle': 'Get inspired by ready-made templates.',
    'center.full': 'Show more',
    'center.less': 'Show less',
    'center.onlyFuture': 'Changes apply to future runs. Existing conversations keep their original workspace.',
    'center.failed': 'Could not complete the action. Try again.',
    'center.cleanupFailed': 'Task deleted. Retry deleting the remaining runs under Archived.',
    'center.archiveFailed': 'Task deleted, but its run history could not be archived.',
    'center.impact': 'You can delete ${count} of the previous runs.',
    'center.none': 'No automation tasks',
    'center.filter': 'Filter',
    'center.filtered': 'Filtered',
    'center.reset': 'Clear filters',
    'center.manage': 'Manage',
    'center.start': 'Run now',
    'center.stop': 'Stop',
    'center.allStates': 'All statuses',
    'center.allDates': 'All dates',
    'center.yesterday': 'Yesterday',
    'center.week': 'Last 7 days',
    'center.month': 'Last 30 days',
    'center.custom': 'Custom dates',
    'center.from': 'Start date',
    'center.until': 'End date',
    'center.to': 'to',
    'center.onlyUnread': 'Unread only',
    'center.succeeded': 'Succeeded',
    'center.interrupted': 'Interrupted',
    'center.noResults': 'No matching runs',
    'center.selectFiltered': 'Select all filtered',
    'center.chosen': '${count} selected',
    'center.read': 'Mark as read',
    'center.remove': 'Delete records',
    'center.done': 'Done',
    'center.readCount': 'Marked ${count} as read',
    'center.removeCount': 'Deleted ${count}, skipped ${skipped}',
    'center.removeOne': 'Delete this run',
    'center.confirmOne': 'Delete this run and its conversation, including follow-ups. The schedule will be kept.',
    'center.confirmMany':
        'Delete ${count} runs and their conversations, including follow-ups? ${skipped} active or protected runs will be skipped.',
    'center.protected': 'Active or protected runs cannot be deleted',
    'center.legacy': 'Uncategorized tasks',
    'center.legacyTitle': 'About uncategorized tasks',
    'center.legacyBody':
        'These runs came from automated tasks that were deleted, had their triggers removed, or can no longer be identified. You can still view the run details.',
    'center.runHistory': 'Run history',
    'center.triggeredAt': 'Triggered at ${time}',
    'center.outside': 'The new run is outside the current filter.',
    'center.reveal': 'Show this run',
    'center.noSummary': 'No summary available',
    'center.previous': 'Previous',
    'center.nextRun': 'Next',
    'center.alreadyRead': 'This run has been read and is no longer in the unread list',
    'center.unavailable': 'Conversation unavailable for this run',
    'center.category.all': 'All',
    'center.category.work': 'Work',
    'center.category.study': 'Study',
    'center.category.life': 'Life',
    'center.category.news': 'News',
    'center.category.fun': 'Fun',
    'center.category.creative': 'Creative',
    'center.choose': 'Choose how to create your automation',
    'center.manual': 'Create manually',
    'center.manualHint': 'Enter the instructions, schedule, and delivery settings.',
    'center.start.quick': 'Start a chat',
    'center.start.templates': 'Browse templates',
    'center.start.manual': 'Set up',
    'center.back': 'Back',
    'center.apply': 'Use template',
    'center.templates': 'Create from templates',
    'center.createTitle.quick': 'Quick-create an automation',
    'center.createTitle.templates': 'Create an automation from a template',
    'center.createTitle.manual': 'Create an automation manually',
    'center.enabled': 'Enabled',
    'center.disabled': 'Disabled',
    'center.builtin': 'Built in',
    'center.memory': 'Long-term memory maintenance',
    'center.removed': 'This automation was deleted',
    'center.removedWithHistory': 'Task deleted. Runs kept in ${group}: ${count}.',
    'center.alsoDelete': 'Also delete previous runs and conversations',
    'center.keepHistory':
        'Run history is unavailable. Only the automation will be deleted. All runs and conversations will be kept.',
    'center.chooseTime': 'Choose a run time',
    'center.saved': 'Saved',
    'template.tpl-agenda.title': 'Daily agenda',
    'template.tpl-agenda.description': 'Review today’s events and preparation',
    'template.tpl-agenda.content':
        'Review today’s connected calendars. List times, locations, preparation and conflicts.',
    'template.tpl-competitors.title': 'Competitor watch',
    'template.tpl-competitors.description': 'Track product releases',
    'template.tpl-competitors.content':
        'Check official updates for competitors listed in the workspace, compare with the previous report and cite original links.',
    'template.tpl-minutes.title': 'Meeting minutes',
    'template.tpl-minutes.description': 'Extract decisions and owners',
    'template.tpl-minutes.content':
        'Read today’s meeting notes in this workspace. List decisions, owners, due dates and open questions.',
    'template.tpl-repo.title': 'Repository review',
    'template.tpl-repo.description': 'Review recent changes and tests',
    'template.tpl-repo.content':
        'Review the last day of Git commits and available test reports in this workspace. List follow-up actions.',
    'template.tpl-reading.title': 'Reading list',
    'template.tpl-reading.description': 'Organize articles to read',
    'template.tpl-reading.content':
        'Group unread links from the workspace reading list by topic and recommend a reading order with reasons.',
    'run.summaryInstruction':
        '\nOn a separate final line, summarize this run in up to 200 characters using JSON with only the summary field, e.g. {"summary":"Task completed"}',
    'run.memoryUnchanged': 'No long-term memory updates',
    'run.triggerFailed': 'Could not trigger the scheduled task',
    'run.deleteFailed': 'Could not delete the scheduled task',
    'run.historyUnavailable': 'Run history is unavailable',
    'trigger.info.event': '[event] Event-driven task, auto-triggered by ${bundle}:${event} ',
    'trigger.info.scheduled': '[scheduled] One-shot task, runs once ',
    'trigger.info.cron': '[cron] Recurring task, fires at ${cron} ',

    'cron.desc.dowNames.0': 'Sun',
    'cron.desc.dowNames.1': 'Mon',
    'cron.desc.dowNames.2': 'Tue',
    'cron.desc.dowNames.3': 'Wed',
    'cron.desc.dowNames.4': 'Thu',
    'cron.desc.dowNames.5': 'Fri',
    'cron.desc.dowNames.6': 'Sat',
    'cron.desc.dow': '${day}',

    // ========== 模板 ==========
    'template.tpl-interview-prep.title': 'Interview Prep Reminder',
    'template.tpl-interview-prep.description':
        'Remind you to review LLM interview topics every 2 hours on weekdays, with 3 mock questions',
    'template.tpl-interview-prep.content':
        'Please generate 3 LLM-related interview questions covering Transformer architecture, training techniques and inference optimization, and provide key reference answers.',
    'template.tpl-meeting-prep.title': 'Meeting Preparation',
    'template.tpl-meeting-prep.description':
        'Organize meeting topics, goals, open questions and related materials ahead of time',
    'template.tpl-meeting-prep.content':
        'Please help me prepare materials for the upcoming meeting. List the agenda, the goal of each topic, questions to confirm in advance, and any related reference materials.',
    'template.tpl-health-checkup.title': 'Checkup Appointment Reminder',
    'template.tpl-health-checkup.description':
        'Remind you to book your annual checkup at the specified time and confirm available slots',
    'template.tpl-health-checkup.content':
        'Please remind me to book my annual checkup. Summarize pre-checkup precautions (e.g. fasting, clothing) and list the recommended key examinations.',
    'template.tpl-daily-ai-news.title': 'Daily AI News',
    'template.tpl-daily-ai-news.description':
        "Follow the day's key AI developments in coding and embodied intelligence, with 3-5 noteworthy picks",
    'template.tpl-daily-ai-news.content':
        "Please search and summarize today's latest AI developments, focusing on AI coding and embodied intelligence. Pick 3-5 of the most noteworthy news items, each with title, source, core summary and industry impact analysis.",
    'template.tpl-daily-english.title': '5 English Words a Day',
    'template.tpl-daily-english.description':
        'Recommend 5 practical high-frequency English words daily, with definitions, phonetics, examples and memory tips',
    'template.tpl-daily-english.content':
        'Please recommend 5 practical high-frequency English words. For each word include: definition, phonetics, 2 example sentences, and one memory tip. Intermediate to advanced level.',
    'template.tpl-weekly-report.title': 'Weekly Work Report',
    'template.tpl-weekly-report.description':
        "Summarize PR and Issue progress every Friday, with key updates and next week's plan",
    'template.tpl-weekly-report.content':
        "Please generate this week's work report. Summarize the main work completed, key progress and problems encountered this week, and list next week's plan and priorities. Format it in clear sections, suitable for sharing with the team.",
    'template.tpl-daily-question.title': 'A "Why" a Day',
    'template.tpl-daily-question.description':
        'Ask one interesting question a day for you to ponder first; light tone, answers within 200-300 words',
    'template.tpl-daily-question.content':
        'Please raise an interesting "why" question (science, daily life, history, etc.), let me think first, then give an answer within 200-300 words. Keep the tone light and fun, suitable for casual reading.',
    'template.tpl-bedtime-story.title': 'Daily Bedtime Story',
    'template.tpl-bedtime-story.description': 'Generate a warm, fun story readable in 3-5 minutes with a complete plot',
    'template.tpl-bedtime-story.content':
        'Please create an original, warm and fun bedtime story for kids aged 4-8. Requirements: readable in about 3-5 minutes, complete and positive plot, containing a small lesson or inspiration. Keep the language simple and vivid, suitable for parents to read aloud.',
    'template.tpl-movie-recommend.title': 'Classic Movie Recommendation',
    'template.tpl-movie-recommend.description':
        'Recommend a classic movie with a brief plot and why it is worth watching, from anywhere in the world',
    'template.tpl-movie-recommend.content':
        'Please recommend a classic movie. Briefly introduce the plot (no key spoilers), director and main actors, explain why it is recommended and good viewing scenarios. Any country or era; pick a different genre each time.',
    'template.tpl-parent-reminder.title': 'Call Parents Reminder',
    'template.tpl-parent-reminder.description':
        'Remind you to call or message your family every Sunday at 10:00 and check in with a quick greeting',
    'template.tpl-parent-reminder.content':
        'Today is a great day to reach out to family! Help me come up with warm topics and greetings: caring about their health, sharing recent life updates, or discussing interesting news. Also suggest practical ways I could help them.',
    'template.tpl-history-today.title': 'On This Day in History',
    'template.tpl-history-today.description':
        'Pick a random "on this day" event from tech, literature, film and beyond, told in 200-300 words',
    'template.tpl-history-today.content':
        'Please tell me about one interesting or significant event that happened on this day in history. Pick randomly from technology, literature, film, music and other fields, and narrate the story and its impact vividly in 200-300 words.',
    'template.tpl-new-email-summary.title': 'Smart Email Summary',
    'template.tpl-new-email-summary.description':
        'Automatically summarize incoming emails with priority and action items',
    'template.tpl-new-email-summary.content':
        "Please summarize the newly received email intelligently. Extract the core content, the sender's intent, items requiring reply or action, and suggest a priority. Highlight any deadlines or appointment information.",
    'template.tpl-wallpaper-gen.title': 'Cute Pet Phone Wallpaper',
    'template.tpl-wallpaper-gen.description':
        'Pick from 7 styles at random and get a 9:16 ultra-HD pet phone wallpaper',
    'template.tpl-wallpaper-gen.content':
        'Please generate a cute pet phone wallpaper. Randomly pick one of these styles: watercolor, flat illustration, pixel art, Japanese manga, fluffy realism, low-poly 3D, minimalist line art. The wallpaper should be 9:16, warm and adorable, suitable as a phone lock screen or desktop background.'
};
