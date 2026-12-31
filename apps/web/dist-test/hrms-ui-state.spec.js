"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_test_1 = require("node:test");
const strict_1 = __importDefault(require("node:assert/strict"));
const hrms_ui_state_1 = require("./hrms-ui-state");
(0, node_test_1.describe)('HRMS payroll UI guardrails', () => {
    (0, node_test_1.it)('forces read-only controls when payroll run is LOCKED or DISBURSED', () => {
        const locked = (0, hrms_ui_state_1.derivePayrollUiState)({
            status: 'LOCKED',
            makerUserId: 'u-hr',
            activeUserId: 'u-cfo',
            activeRole: 'TRUST_CFO',
            isSingleSchool: false,
        });
        strict_1.default.equal(locked.isReadOnly, true);
        strict_1.default.equal(locked.canCalculate, false);
        strict_1.default.equal(locked.canLock, false);
    });
    (0, node_test_1.it)('prevents maker self-approval in UI state even if maker holds TRUST_CFO role', () => {
        const self = (0, hrms_ui_state_1.derivePayrollUiState)({
            status: 'CALCULATED',
            makerUserId: 'u-cfo',
            activeUserId: 'u-cfo',
            activeRole: 'TRUST_CFO',
            isSingleSchool: false,
        });
        strict_1.default.equal(self.canLock, false);
        strict_1.default.match(self.lockDisabledReason ?? '', /distinct checker/i);
    });
    (0, node_test_1.it)('enables lock only for distinct authorized checker on CALCULATED run', () => {
        const draft = (0, hrms_ui_state_1.derivePayrollUiState)({
            status: 'DRAFT',
            makerUserId: 'u-hr',
            activeUserId: 'u-cfo',
            activeRole: 'TRUST_CFO',
            isSingleSchool: false,
        });
        strict_1.default.equal(draft.canLock, false);
        const ready = (0, hrms_ui_state_1.derivePayrollUiState)({
            status: 'CALCULATED',
            makerUserId: 'u-hr',
            activeUserId: 'u-cfo',
            activeRole: 'TRUST_CFO',
            isSingleSchool: false,
        });
        strict_1.default.equal(ready.canLock, true);
        strict_1.default.equal(ready.lockDisabledReason, null);
    });
});
