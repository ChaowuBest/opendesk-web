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

export const enUs: Record<string, string> = {
    'app.name': 'Trash',

    // Renderer
    'renderer.filetrash.title': 'Trash',
    'renderer.filetrash.summary': '${tasks} tasks · ${files} files',
    'renderer.filetrash.searchPlaceholder': 'Search file name or path (* wildcard)',
    'renderer.filetrash.searchClear': 'Clear search',
    'renderer.filetrash.taskFiles': '${count} files',
    'renderer.filetrash.empty': 'Trash is empty',
    'renderer.filetrash.emptyHint': 'Deleted files from sandboxed tasks show up here',
    'renderer.filetrash.noMatch': 'No matching files',
    'renderer.filetrash.noMatchHint': 'Try another file name or path fragment',
    'renderer.filetrash.loading': 'Loading…',
    'renderer.filetrash.loadFailed': 'Failed to load the trash',
    'renderer.filetrash.retry': 'Retry',
    'renderer.filetrash.unnamedTask': 'Untitled task',
    'renderer.filetrash.focusEmpty': 'This task has not deleted any files yet',
    'renderer.filetrash.columnName': 'File',
    'renderer.filetrash.columnTime': 'Deleted at',
    'renderer.filetrash.columnActions': 'Actions',
    'renderer.filetrash.lastMessage': 'Last message',
    'renderer.filetrash.pageInfo': 'Page ${page} of ${pages} · ${count} files',
    'renderer.filetrash.prevPage': 'Previous',
    'renderer.filetrash.nextPage': 'Next',
    'renderer.filetrash.pageSizeLabel': 'Rows per page',
    'renderer.filetrash.open': 'Open',
    'renderer.filetrash.opening': 'Opening…',
    'renderer.filetrash.openTitle': 'Open a copy of the trashed file with the default app',
    'renderer.filetrash.restore': 'Restore',
    'renderer.filetrash.restoring': 'Restoring…',
    'renderer.filetrash.restoreTitle': 'Copy the file back to its original path',
    'renderer.filetrash.justNow': 'just now',
    'renderer.filetrash.minutesAgo': '${count} min ago',
    'renderer.filetrash.hoursAgo': '${count} h ago',
    'renderer.filetrash.expand': 'Expand deleted files of this task',
    'renderer.filetrash.collapse': 'Collapse deleted files of this task',

    // Open / restore result dialogs
    'renderer.filetrash.confirm': 'Got it',
    'renderer.filetrash.cancel': 'Cancel',
    'renderer.filetrash.openFailedTitle': 'Open failed',
    'renderer.filetrash.openFailedMessage': 'Cannot open the file:\n${message}',
    'renderer.filetrash.restoreSuccessTitle': 'Restored',
    'renderer.filetrash.restoreSuccessMessage': 'The file was copied back to:\n${path}',
    'renderer.filetrash.restoreFailedTitle': 'Restore failed',
    'renderer.filetrash.restoreFailedMessage': 'Cannot restore the file:\n${message}',
    'renderer.filetrash.identicalTitle': 'Identical content',
    'renderer.filetrash.identicalMessage':
        'The trashed file is identical to the existing file at the target path, no restore needed.\n${path}',
    'renderer.filetrash.overwriteTitle': 'File already exists',
    'renderer.filetrash.overwriteMessage':
        'A different file already exists at the target path (last modified ${mtime}). Overwrite it?\n${path}',
    'renderer.filetrash.overwriteMessageNoTime':
        'A different file already exists at the target path. Overwrite it?\n${path}',
    'renderer.filetrash.overwriteConfirm': 'Overwrite',

    // Failure reasons (restore/open failures; technical details stay in the logs)
    'error.invalid_task_id': 'Invalid task identifier',
    'error.invalid_uuid': 'Invalid file identifier',
    'error.entry_not_found': 'This trash entry no longer exists, it may have been cleaned up',
    'error.back_file_missing': 'The trashed file is gone',
    'error.parent_directory_failed': 'Cannot create the folder for the original path',
    'error.copy_failed': 'Copying the file failed',
    'error.missing_identifiers': 'Missing task or file identifier'
};
