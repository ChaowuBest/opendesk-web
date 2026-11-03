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
    'renderer.inspiration.title': 'Inspiration',
    'renderer.inspiration.eyebrow': 'START WITH THE RESULT',
    'renderer.inspiration.subtitle': 'Find a great example. Make it your own.',
    'renderer.inspiration.homeEntry': 'Explore what you can create with Inspiration',
    'renderer.inspiration.caseCount': '${count} curated cases',
    'renderer.inspiration.categories': 'Case categories',
    'renderer.inspiration.category.all': 'Featured',
    'renderer.inspiration.category.analysis': 'Data analysis',
    'renderer.inspiration.category.productivity': 'Productivity',
    'renderer.inspiration.category.website': 'Websites',
    'renderer.inspiration.category.games': 'Games',
    'renderer.inspiration.category.image': 'Images',
    'renderer.inspiration.category.video': 'Videos',
    'renderer.inspiration.category.music': 'Music',
    'renderer.inspiration.category.3d-model': '3D models',
    'renderer.inspiration.category.other': 'Other',
    'renderer.inspiration.category.favorites': 'Favorites',
    'renderer.inspiration.search': 'Search cases or results…',
    'renderer.inspiration.catalogNote': 'Every case includes sample inputs, a result preview and an editable recipe.',
    'renderer.inspiration.recipe': 'Recipe',
    'renderer.inspiration.template': 'Website template',
    'renderer.inspiration.artifactCount': '${count} outputs',
    'renderer.inspiration.favorite': 'Save to favorites',
    'renderer.inspiration.unfavorite': 'Remove from favorites',
    'renderer.inspiration.empty': 'No matching inspirations',
    'renderer.inspiration.emptyHint': 'Try another search or category, or save a case to your favorites.',
    'renderer.inspiration.back': 'Back to inspiration',
    'renderer.inspiration.preview': 'Result preview',
    'renderer.inspiration.sampleResult': 'Sample result · Read only',
    'renderer.inspiration.outputs': 'Expected outputs',
    'renderer.inspiration.version': 'Version ${version}',
    'renderer.inspiration.mainAgent': 'Main Agent',
    'renderer.inspiration.mainAgentHint': 'Uses your current model and capabilities.',
    'renderer.inspiration.reservedExpert':
        'This version uses the main Agent. The expert specified by this case will be supported in a later version.',
    'renderer.inspiration.skills': 'Required skills',
    'renderer.inspiration.inputs': 'Prepare inputs',
    'renderer.inspiration.useSamples': 'Use the included sample files',
    'renderer.inspiration.required': 'Required',
    'renderer.inspiration.sampleFile': 'Sample: ${name}',
    'renderer.inspiration.noFile': 'No file selected',
    'renderer.inspiration.chooseFile': 'Choose file',
    'renderer.inspiration.clearFile': 'Clear selected file',
    'renderer.inspiration.prompt': 'Recipe · Editable',
    'renderer.inspiration.promptHint': 'Describe your goals so the Agent can adapt this case to your needs.',
    'renderer.inspiration.templateHint':
        'A copy of the template will be placed in the task workspace for you to adapt.',
    'renderer.inspiration.makeYours': 'Make it yours',
    'renderer.inspiration.sendToChat': 'Send to chat',
    'renderer.inspiration.sendToTask': 'Send to existing task',
    'renderer.inspiration.draftHint': 'Prepare a draft and reference files, then review and send to start generating.',
    'renderer.inspiration.chooseTask': 'Choose an existing task',
    'renderer.inspiration.addToTask': 'Add draft',
    'renderer.inspiration.noTasks': 'No tasks available. Choose “Make it yours” to create one.',
    'renderer.inspiration.loading': 'Loading inspiration…',
    'renderer.inspiration.loadingPreview': 'Loading result preview…',
    'renderer.inspiration.loadFailed': 'Could not load inspiration. Please try again.',
    'renderer.inspiration.previewFailed': 'Could not load the preview. Please try again.',
    'renderer.inspiration.fileFailed': 'Could not select a file. Please try again.',
    'renderer.inspiration.tasksFailed': 'Could not load tasks. Please try again.',
    'renderer.inspiration.retry': 'Retry',
    'renderer.inspiration.promptRequired': 'Please enter a recipe first.',
    'renderer.inspiration.inputRequired': 'Provide “${name}” or enable sample files.',
    'renderer.inspiration.preparing': 'Preparing reference files and the task draft…',
    'renderer.inspiration.prepared': 'Your draft is ready. Review and send it from the input box.',
    'renderer.inspiration.errorUnavailable': 'Inspiration is unavailable. Please try again.',
    'renderer.inspiration.errorDraft': 'Could not save the draft. Please try again.',
    'renderer.inspiration.errorPrepare': 'Could not prepare the case. Please try again.',
    'renderer.inspiration.error.invalidRequest': 'Invalid case preparation request. Return to the case and try again.',
    'renderer.inspiration.error.invalidWorkspace':
        'The workspace or its inspiration folder is invalid. Check your workspace settings.',
    'renderer.inspiration.error.invalidReceipt':
        'The case preparation record is no longer valid. Retry to prepare it again.',
    'renderer.inspiration.localMachine': 'Local',
    'renderer.inspiration.localOnlyHint':
        'This case uses local reference files and runs on this computer only. Your default execution device is unchanged.',
    'renderer.inspiration.error.requestConflict':
        'This request was used for a different case configuration. Return to the case and prepare it again.',
    'renderer.inspiration.error.caseNotFound': 'This case could not be found. Reload the inspiration catalog.',
    'renderer.inspiration.error.invalidAsset': 'A case resource is invalid or missing. The task could not be prepared.',
    'renderer.inspiration.error.fileTooLarge': 'The input file exceeds the size limit. Choose a smaller file.',
    'renderer.inspiration.error.missingInput': 'A required input is missing. Choose a file or enable sample files.',
    'renderer.inspiration.error.invalidInput': 'An input file or value is invalid. Check it and try again.',
    'renderer.inspiration.error.invalidTarget': 'The target task is unavailable. Choose another task.',
    'renderer.inspiration.error.skillUnavailable':
        'A required skill is unavailable. Install and enable it, then try again.',
    'renderer.inspiration.error.prepareFailed':
        'The case could not be prepared. Your inputs were kept. Please try again.',
    'renderer.inspiration.executionContext':
        'Task workspace: ${workspace}\nCase output directory: ${outputDirectory}\nTemplate entry: ${template}\nInput material: ${inputs}\nExpected outputs: ${outputs}\nSave results in the case output directory. Expected output paths are relative to that directory. If a website template is provided, edit the entry page in the template copy, preserve its structure and preview the generated page in the browser.',
    'renderer.inspiration.skillContext':
        'Load these skills for the task, matching each exact application and skill name rather than a same-named skill from another application: ${skills}',
    'renderer.inspiration.community': 'Community',
    'renderer.inspiration.download': 'Download',
    'renderer.inspiration.downloading': 'Downloading',
    'renderer.inspiration.installing': 'Installing',
    'renderer.inspiration.installed': 'Installed',
    'renderer.inspiration.downloadFailed': 'Download failed. Please retry.',
    'renderer.inspiration.downloadHint':
        'Cases are downloaded from the community archive and installed automatically after verification.',
    'inspiration.download.notifyTitle': 'Inspiration',
    'inspiration.download.notifySuccess': '${name} has been installed. Try it in Inspiration.',
    'inspiration.download.notifyFailed': 'Failed to download ${name}: ${error}'
};
