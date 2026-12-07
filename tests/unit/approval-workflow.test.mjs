import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  validateSteps, toStepPayload, fromVersionSteps, describeCondition, describeApprover, opsForField,
  workflowProgressLabel, waitingFor, canActOnWorkflow, currentStep, MAX_STEPS,
} from '../../src/lib/workflow.js';

// Approval Workflow Engine (20261205_1): what the settings page sends and how
// a running route reads on the request pages. The DB re-checks all of it.

test('validateSteps: a normal route is fine', () => {
  assert.deepEqual(validateSteps([
    { name: 'Manager', approver_type: 'MANAGER', conditions: [] },
    { name: 'HR', approver_type: 'HR', conditions: [{ field: 'days_back', op: 'gt', value: 3 }] },
  ]), []);
});

test('validateSteps: empty, too long, missing approver, missing person, broken condition', () => {
  assert.deepEqual(validateSteps([]), ['Add at least one step.']);
  const eleven = Array.from({ length: MAX_STEPS + 1 }, () => ({ approver_type: 'HR' }));
  assert.ok(validateSteps(eleven).includes('A workflow can have at most 10 steps.'));
  assert.deepEqual(validateSteps([{ approver_type: 'BOSS' }]), ['Step 1: pick who approves.']);
  assert.deepEqual(validateSteps([{ approver_type: 'SPECIFIC_PERSON' }]), ['Step 1: pick the person who approves.']);
  assert.deepEqual(validateSteps([{ approver_type: 'HR', conditions: [{ field: 'days_back', op: 'gt', value: 'abc' }] }]),
    ['Step 1: a condition is incomplete.']);
  assert.deepEqual(validateSteps([{ approver_type: 'HR', conditions: [{ field: 'department', op: 'gt', value: 'Sales' }] }]),
    ['Step 1: a condition is incomplete.'], 'department has no greater-than');
  assert.deepEqual(validateSteps([{ approver_type: 'HR', conditions: [{ field: 'outlet_id', op: 'eq', value: '' }] }]),
    ['Step 1: a condition is incomplete.'], 'outlet not picked');
});

test('toStepPayload: numbers stay numbers, booleans stay booleans, person only for a named person', () => {
  const out = toStepPayload([
    { name: '  ', approver_type: 'MANAGER', approver_profile_id: 'x', conditions: [{ field: 'days_back', op: 'gte', value: '7' }] },
    { name: 'Plant head', approver_type: 'SPECIFIC_PERSON', approver_profile_id: 'p1', conditions: [{ field: 'has_clock_in', op: 'eq', value: 'false' }] },
  ]);
  assert.deepEqual(out, [
    { step_order: 1, name: 'Step 1', approver_type: 'MANAGER', approver_profile_id: null, conditions: [{ field: 'days_back', op: 'gte', value: 7 }] },
    { step_order: 2, name: 'Plant head', approver_type: 'SPECIFIC_PERSON', approver_profile_id: 'p1', conditions: [{ field: 'has_clock_in', op: 'eq', value: false }] },
  ]);
});

test('fromVersionSteps round-trips what wf_get returns', () => {
  const saved = [{ step_order: 1, name: 'HR', approver_type: 'HR', approver_profile_id: null, approver_profile_name: null, conditions: [] }];
  assert.deepEqual(fromVersionSteps(saved), [{ name: 'HR', approver_type: 'HR', approver_profile_id: null, conditions: [] }]);
  assert.deepEqual(toStepPayload(fromVersionSteps(saved)), [{ step_order: 1, name: 'HR', approver_type: 'HR', approver_profile_id: null, conditions: [] }]);
});

test('describe: conditions and approvers read as plain English', () => {
  assert.equal(describeCondition({ field: 'days_back', op: 'gt', value: 3 }), 'Days since the day being corrected more than 3 days');
  assert.equal(describeCondition({ field: 'days_back', op: 'eq', value: 1 }), 'Days since the day being corrected exactly 1 day');
  assert.equal(describeCondition({ field: 'outlet_id', op: 'eq', value: 'o1' }, { outlets: [{ id: 'o1', name: 'Factory' }] }), 'Outlet is Factory');
  assert.equal(describeCondition({ field: 'requester_role', op: 'neq', value: 'admin' }), 'Employee role is not HR');
  assert.equal(describeCondition({ field: 'has_clock_out', op: 'eq', value: false }), 'Clock Out given is no');
  assert.equal(describeApprover({ approver_type: 'SPECIFIC_PERSON' }, 'Priya'), 'A named person: Priya');
  assert.equal(describeApprover({ approver_type: 'SKIP_MANAGER' }), "Manager's manager");
  assert.deepEqual(opsForField('department').map((o) => o.value), ['eq', 'neq']);
});

const running = {
  status: 'pending', current_step_order: 3, act_as: null,
  steps: [
    { step_order: 1, name: 'Manager', status: 'approved', approvers: ['Manoj'] },
    { step_order: 2, name: 'Dept head', status: 'skipped', approvers: [] },
    { step_order: 3, name: 'HR', status: 'pending', approvers: ['Hema', 'Harsh'] },
  ],
};

test('progress: skipped steps do not count; waiting-for lists the current approvers', () => {
  assert.equal(currentStep(running).name, 'HR');
  assert.equal(workflowProgressLabel(running), 'Step 2 of 2 · HR');
  assert.equal(waitingFor(running), 'Hema, Harsh');
  assert.equal(workflowProgressLabel({ ...running, status: 'approved' }), null);
  assert.equal(waitingFor({ ...running, status: 'rejected' }), '');
});

test('canActOnWorkflow: only a pending route with an approver or override role', () => {
  assert.equal(canActOnWorkflow(running), false);
  assert.equal(canActOnWorkflow({ ...running, act_as: 'approver' }), true);
  assert.equal(canActOnWorkflow({ ...running, act_as: 'override' }), true);
  assert.equal(canActOnWorkflow({ ...running, act_as: 'approver', status: 'approved' }), false);
  assert.equal(canActOnWorkflow(null), false);
});
