// CLI commands for workflow-orchestrator
import { loadConfig, saveConfig, validateConfig, saveWorkflowState, listWorkflows, deleteWorkflowState, saveWorkflowArtifact } from './config.js';

export function registerCLICommands() {
  // CLI commands will be registered here
  // This file will be expanded when CLI support is fully implemented
}

// CLI command: workflow start
export async function cmdWorkflowStart(args) {
  const { task, repo, model, ...options } = args;
  
  if (!task) {
    console.error('Error: task is required');
    console.error('Usage: dsh workflow start <task> [options]');
    console.error('');
    console.error('Options:');
    console.error('  --repo <path>       Repository root directory (default: current directory)');
    console.error('  --model <name>      Model for implementation (default: radiance/qwen4-35b-a3b-iq4r)');
    console.error('  --plan-model <name> Model for planning (default: radiance/qwen4-35b-a3b-iq4r)');
    console.error('  --no-plan           Skip plan phase and go directly to implementation');
    console.error('  --max-fixes <num>   Maximum fix cycles (default: 3)');
    console.error('  --threshold <num>   Review threshold before fixing (default: 10)');
    console.error('  --auto-approve      Auto-approve plans without user interaction');
    console.error('  --dry-run           Show what would be done without executing');
    return 1;
  }
  
  const workdir = repo || '.';
  
  // Load config from file
  let config = loadConfig(workdir);
  
  // Override with command-line options
  if (model) config.implementModel = model;
  if (options.planModel) config.defaultModel = options.planModel;
  if (options.maxFixes) config.maxFixCycles = Number(options.maxFixes);
  if (options.threshold) config.reviewThreshold = Number(options.threshold);
  if (options.autoApprove) config.autoApprovePlans = true;
  if (options.noPlan) config.planFirst = false;
  
  // Validate config
  const errors = validateConfig(config);
  if (errors.length > 0) {
    console.error('Configuration errors:');
    errors.forEach(err => console.error(`  - ${err}`));
    return 1;
  }
  
  console.log(`Starting workflow for task: ${task}`);
  console.log(`Repository: ${workdir}`);
  console.log(`Implementation model: ${config.implementModel}`);
  console.log(`Plan model: ${config.defaultModel}`);
  console.log('');
  
  if (options.dryRun) {
    console.log('Dry run mode - would execute:');
    console.log(`  1. Explore codebase and generate plan using ${config.defaultModel}`);
    if (config.planFirst && !config.autoApprovePlans) {
      console.log('  2. Present plan for user approval');
    }
    console.log(`  3. Implement using ${config.implementModel}`);
    console.log('  4. Review with severity-based findings');
    console.log(`  5. Fix cycles (max: ${config.maxFixCycles}, threshold: ${config.reviewThreshold})`);
    console.log('  6. Final verification');
    console.log('');
    console.log('Run without --dry-run to execute the workflow.');
    return 0;
  }
  
  // In a real implementation, this would start the workflow
  console.log('Workflow execution would be triggered here.');
  console.log('This CLI command is a placeholder for future implementation.');
  
  return 0;
}

// CLI command: workflow status
export async function cmdWorkflowStatus(args) {
  const { id, repo } = args;
  
  if (!id) {
    console.error('Error: workflow ID is required');
    console.error('Usage: dsh workflow status <id> [options]');
    console.error('');
    console.error('Options:');
    console.error('  --repo <path>  Repository root directory (default: current directory)');
    return 1;
  }
  
  const workdir = repo || '.';
  const workdirPath = workdir === '.' ? process.cwd() : workdir;
  
  const workflows = listWorkflows(workdirPath);
  const workflow = workflows.find(w => w.id === id);
  
  if (!workflow) {
    console.log(`Workflow ${id} not found.`);
    return 1;
  }
  
  console.log(`Workflow: ${id}`);
  console.log(`Status: ${workflow.status || 'unknown'}`);
  console.log(`Phase: ${workflow.currentPhase || 'unknown'}`);
  console.log(`Started: ${new Date(workflow.startedAt || 'unknown').toLocaleString()}`);
  console.log(`Updated: ${new Date(workflow.updatedAt || 'unknown').toLocaleString()}`);
  
  if (workflow.plan) {
    console.log('\nPlan:');
    console.log(workflow.plan.substring(0, 200) + (workflow.plan.length > 200 ? '...' : ''));
  }
  
  if (workflow.findings) {
    console.log(`\nFindings: ${workflow.findings}`);
  }
  
  if (workflow.severityScore) {
    console.log(`Severity Score: ${workflow.severityScore}`);
  }
  
  if (workflow.fixCycles) {
    console.log(`Fix Cycles: ${workflow.fixCycles}`);
  }
  
  return 0;
}

// CLI command: workflow cancel
export async function cmdWorkflowCancel(args) {
  const { id, repo } = args;
  
  if (!id) {
    console.error('Error: workflow ID is required');
    console.error('Usage: dsh workflow cancel <id> [options]');
    console.error('');
    console.error('Options:');
    console.error('  --repo <path>  Repository root directory (default: current directory)');
    return 1;
  }
  
  const workdir = repo || '.';
  const workdirPath = workdir === '.' ? process.cwd() : workdir;
  
  const workflows = listWorkflows(workdirPath);
  const workflow = workflows.find(w => w.id === id);
  
  if (!workflow) {
    console.log(`Workflow ${id} not found.`);
    return 1;
  }
  
  const deleted = deleteWorkflowState(workdirPath, id);
  
  if (deleted) {
    console.log(`Workflow ${id} cancelled and state deleted.`);
  } else {
    console.log(`Failed to cancel workflow ${id}.`);
  }
  
  return 0;
}

// CLI command: workflow list
export async function cmdWorkflowList(args) {
  const { repo } = args;
  
  const workdir = repo || '.';
  const workdirPath = workdir === '.' ? process.cwd() : workdir;
  
  const workflows = listWorkflows(workdirPath);
  
  if (workflows.length === 0) {
    console.log('No workflows found.');
    return 0;
  }
  
  console.log('Workflows:');
  console.log('ID'.padEnd(12), 'Status'.padEnd(10), 'Phase'.padEnd(15), 'Updated');
  console.log('-'.repeat(60));
  
  workflows.forEach(w => {
    const updated = w.updatedAt ? new Date(w.updatedAt).toLocaleString() : 'unknown';
    console.log(
      w.id.padEnd(12),
      (w.status || 'unknown').padEnd(10),
      (w.currentPhase || 'unknown').padEnd(15),
      updated
    );
  });
  
  return 0;
}

// CLI command: workflow config
export async function cmdWorkflowConfig(args) {
  const { repo, key, value } = args;
  
  const workdir = repo || '.';
  const workdirPath = workdir === '.' ? process.cwd() : workdir;
  
  // Load existing config
  let config = loadConfig(workdirPath);
  
  if (key && value) {
    // Set config value
    config[key] = value;
    
    // Validate
    const errors = validateConfig(config);
    if (errors.length > 0) {
      console.error('Validation errors:');
      errors.forEach(err => console.error(`  - ${err}`));
      return 1;
    }
    
    // Save config
    config = saveConfig(workdirPath, { [key]: value });
    console.log(`Set ${key} = ${value}`);
    console.log('Updated config:', JSON.stringify(config, null, 2));
  } else {
    // Display current config
    console.log('Current configuration:');
    console.log(JSON.stringify(config, null, 2));
  }
  
  return 0;
}

// Register all CLI commands
export function registerAllCLICommands(dsh) {
  dsh.registerCommand({
    name: 'workflow',
    description: 'Workflow orchestrator commands',
    subCommands: {
      start: {
        description: 'Start a new workflow',
        options: [
          { name: 'repo', alias: 'r', type: 'string', description: 'Repository path' },
          { name: 'model', alias: 'm', type: 'string', description: 'Implementation model' },
          { name: 'plan-model', type: 'string', description: 'Plan model' },
          { name: 'no-plan', type: 'boolean', description: 'Skip plan phase' },
          { name: 'max-fixes', type: 'number', description: 'Max fix cycles' },
          { name: 'threshold', type: 'number', description: 'Review threshold' },
          { name: 'auto-approve', type: 'boolean', description: 'Auto-approve plans' },
          { name: 'dry-run', type: 'boolean', description: 'Dry run mode' }
        ],
        handler: cmdWorkflowStart
      },
      status: {
        description: 'Show workflow status',
        options: [
          { name: 'repo', alias: 'r', type: 'string', description: 'Repository path' }
        ],
        handler: cmdWorkflowStatus
      },
      cancel: {
        description: 'Cancel a workflow',
        options: [
          { name: 'repo', alias: 'r', type: 'string', description: 'Repository path' }
        ],
        handler: cmdWorkflowCancel
      },
      list: {
        description: 'List all workflows',
        options: [
          { name: 'repo', alias: 'r', type: 'string', description: 'Repository path' }
        ],
        handler: cmdWorkflowList
      },
      config: {
        description: 'Configure workflow settings',
        options: [
          { name: 'repo', alias: 'r', type: 'string', description: 'Repository path' }
        ],
        handler: cmdWorkflowConfig
      }
    }
  });
}
