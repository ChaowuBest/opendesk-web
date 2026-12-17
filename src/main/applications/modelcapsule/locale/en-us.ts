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
    'app.name': 'Local Models',

    // Main process: service and binary
    'error.binaryDownloadFailed': 'Failed to download the capsule runtime (HTTP ${status})',
    'error.binaryDownloadEmpty': 'The downloaded capsule runtime is empty',
    'error.startFailed': 'Failed to start the local model service: ${message}',
    'error.startTimeout': 'The local model service took too long to start; please retry later',
    'error.serviceStopped': 'The local model service exited: ${message}',
    'error.requestFailed': 'Local model service request failed: ${message}',
    'error.invalidModelId': 'Invalid model ID',
    'error.installing': 'This model is already being installed; please wait',
    'error.uninstalling': 'This model is already being uninstalled; please wait',
    'error.installFailed': 'Failed to install the model',
    'error.uninstallFailed': 'Failed to uninstall the model',
    'error.modelNotInstalled': 'Model is not installed: ${id}',
    'error.defaultModelUnsupported': 'This model type cannot be set as the default model: ${id}',

    // Renderer
    'renderer.modelcapsule.title': 'Local Models',
    'renderer.modelcapsule.subtitle': 'On-device model capsule management',
    'renderer.modelcapsule.summary': '${installed} / ${total} models installed',
    'renderer.modelcapsule.searchPlaceholder': 'Search model name, ID, description or tag',
    'renderer.modelcapsule.refresh': 'Refresh',
    'renderer.modelcapsule.retry': 'Retry',
    'renderer.modelcapsule.loading': 'Loading…',
    'renderer.modelcapsule.loadFailed': 'Failed to load models',
    'renderer.modelcapsule.service.idle': 'Local model service is not running',
    'renderer.modelcapsule.service.downloading': 'Downloading the capsule runtime…',
    'renderer.modelcapsule.service.starting': 'Starting the local model service…',
    'renderer.modelcapsule.service.ready': 'Local model service is ready',
    'renderer.modelcapsule.service.errorTitle': 'Failed to start the local model service',
    'renderer.modelcapsule.service.port': 'Port ${port}',
    'renderer.modelcapsule.connection.baseUrl': 'OpenAI-compatible endpoint',
    'renderer.modelcapsule.connection.apiKey': 'API Key',
    'renderer.modelcapsule.connection.copy': 'Copy',
    'renderer.modelcapsule.connection.copied': 'Copied',
    'renderer.modelcapsule.install': 'Install',
    'renderer.modelcapsule.installing': 'Installing…',
    'renderer.modelcapsule.uninstall': 'Uninstall',
    'renderer.modelcapsule.uninstalling': 'Uninstalling…',
    'renderer.modelcapsule.installed': 'Installed',
    'renderer.modelcapsule.notInstalled': 'Not installed',
    'renderer.modelcapsule.setDefault': 'Set as default',
    'renderer.modelcapsule.settingDefault': 'Setting…',
    'renderer.modelcapsule.defaultBadge': 'Default model',
    'renderer.modelcapsule.state.idle': 'Ready',
    'renderer.modelcapsule.state.launching': 'Starting',
    'renderer.modelcapsule.state.running': 'Running',
    'renderer.modelcapsule.state.disabled': 'Disabled',
    'renderer.modelcapsule.state.incompatible': 'Incompatible',
    'renderer.modelcapsule.state.failed': 'Error',
    'renderer.modelcapsule.phase.queued': 'Queued',
    'renderer.modelcapsule.phase.tgz': 'Downloading package',
    'renderer.modelcapsule.phase.main': 'Downloading weights',
    'renderer.modelcapsule.phase.other': '${phase}',
    'renderer.modelcapsule.weights': 'Weights ${size}',
    'renderer.modelcapsule.empty': 'No models available',
    'renderer.modelcapsule.emptyHint': 'Unable to fetch the supported model list right now',
    'renderer.modelcapsule.noMatch': 'No matching models',
    'renderer.modelcapsule.noMatchHint': 'Try another keyword',
    'renderer.modelcapsule.uninstallTitle': 'Uninstall model',
    'renderer.modelcapsule.uninstallMessage': 'Uninstall "${name}"? The downloaded model and weights will be deleted.',
    'renderer.modelcapsule.uninstallConfirm': 'Uninstall',
    'renderer.modelcapsule.cancel': 'Cancel',
    'renderer.modelcapsule.installedOn': 'Installed model: ${name}'
};
