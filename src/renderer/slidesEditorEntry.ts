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

import {
    bootstrapOpenDeskOfficeSlidesEditor,
    type EmbeddedEditorOptions,
    type ExtensionAction,
    type ExtensionPlacement,
    type ExtensionActionContext
} from '@bitclub.ai/opendesk-office/renderer';
import { installOfficePreview } from './applications/office/readOnlyPreview.js';

interface SlidesExtensionLabels {
    groupLabel: string;
    selectionLabel: string;
    selectionTitle: string;
}

interface SlidesHostBridge {
    getExtensionLabels?(): Promise<SlidesExtensionLabels | undefined>;
    onExtensionLabelsChanged?(callback: (labels: SlidesExtensionLabels) => void): () => void;
    notifyExtensionAction(payload: unknown): void;
}

const params = new URLSearchParams(window.location.search);
const extensionGroupLabel = params.get('extensionGroupLabel');
const selectionActionLabel = params.get('selectionActionLabel');
const selectionActionTitle = params.get('selectionActionTitle');

const bridge = (window as unknown as { openDeskOfficeHostBridge?: SlidesHostBridge }).openDeskOfficeHostBridge;

function extensionOptions(labels: SlidesExtensionLabels): Partial<EmbeddedEditorOptions> {
    return {
        extensionGroupLabel: labels.groupLabel,
        extensionActions: [
            {
                id: 'opendesk-ai-selection',
                label: labels.selectionLabel,
                title: labels.selectionTitle,
                icon: 'sparkles',
                placements: ['canvas-toolbar'],
                requiresSelection: true
            }
        ]
    };
}

const slidesOptions = {
    editor: {
        ...(selectionActionLabel && selectionActionTitle
            ? extensionOptions({
                  groupLabel: extensionGroupLabel ?? '',
                  selectionLabel: selectionActionLabel,
                  selectionTitle: selectionActionTitle
              })
            : {}),
        onExtensionAction(action: ExtensionAction, placement: ExtensionPlacement, context: ExtensionActionContext) {
            bridge?.notifyExtensionAction({ action, placement, context });
        }
    },
    onEditorOptionsChanged(apply: (labels: Partial<EmbeddedEditorOptions>) => void) {
        let receivedUpdate = false;
        const stop = bridge?.onExtensionLabelsChanged?.((labels) => {
            receivedUpdate = true;
            apply(extensionOptions(labels));
        });
        void bridge
            ?.getExtensionLabels?.()
            .then((labels) => {
                if (!receivedUpdate && labels) apply(extensionOptions(labels));
            })
            .catch(() => undefined);
        return stop;
    }
};
void bootstrapOpenDeskOfficeSlidesEditor(installOfficePreview(window) ? {} : slidesOptions);
