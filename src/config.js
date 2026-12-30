// Config file support for workflow-orchestrator
import fs from 'fs';
import path from 'path';

// Default configuration
const defaultConfig = {
  defaultModel: 'radiance/qwen4-35b-a3b-iq4r',
  implementModel: 'radiance/qwen4-35b-a3b-iq4r',
  planFirst: true,
  reviewThreshold: 10,
  maxFixCycles: 3,
  autoApprovePlans: false,
  retryDelay: 1000,
  maxRetries: 3
};

// Load config from various locations (in priority order)
export function loadConfig(workdir) {
  const configPaths = [
    path.join(workdir, '.workflow-orchestrator.json'),
    path.join(workdir, '.dsh', 'workflow-orchestrator.json'),
    path.join(workdir, 'package.json')
  ];

  for (const configPath of configPaths) {
    try {
      if (fs.existsSync(configPath)) {
        const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
        
        // Handle package.json with dsh.workflowOrchestrator section
        if (configPath.endsWith('package.json') && config.dsh?.workflowOrchestrator) {
          return { ...defaultConfig, ...config.dsh.workflowOrchestrator };
        }
        
        // Handle .workflow-orchestrator.json
        return { ...defaultConfig, ...config };
      }
    } catch (error) {
      console.warn(`Failed to load config from ${configPath}: ${error.message}`);
    }
  }

  return defaultConfig;
}

// Save config to file
export function saveConfig(workdir, config) {
  const configPath = path.join(workdir, '.workflow-orchestrator.json');
  
  // Read existing config to preserve comments and formatting
  let existingConfig = {};
  try {
    if (fs.existsSync(configPath)) {
      existingConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    }
  } catch (error) {
    console.warn(`Could not read existing config: ${error.message}`);
  }

  const newConfig = { ...existingConfig, ...config };
  fs.writeFileSync(configPath, JSON.stringify(newConfig, null, 2));
  
  return newConfig;
}

// Validate config
export function validateConfig(config) {
  const errors = [];
  
  if (!config.defaultModel || typeof config.defaultModel !== 'string') {
    errors.push('defaultModel must be a non-empty string');
  }
  
  if (!config.implementModel || typeof config.implementModel !== 'string') {
    errors.push('implementModel must be a non-empty string');
  }
  
  if (typeof config.reviewThreshold !== 'number' || config.reviewThreshold < 0) {
    errors.push('reviewThreshold must be a non-negative number');
  }
  
  if (typeof config.maxFixCycles !== 'number' || config.maxFixCycles < 1) {
    errors.push('maxFixCycles must be a positive number');
  }
  
  if (typeof config.retryDelay !== 'number' || config.retryDelay < 0) {
    errors.push('retryDelay must be a non-negative number');
  }
  
  if (typeof config.maxRetries !== 'number' || config.maxRetries < 1) {
    errors.push('maxRetries must be a positive number');
  }
  
  return errors;
}

// Get config for a specific workflow
export function getWorkflowConfig(workdir, workflowId) {
  const workflowConfigPath = path.join(workdir, '.dsh', 'workflows', `${workflowId}.json`);
  
  try {
    if (fs.existsSync(workflowConfigPath)) {
      return JSON.parse(fs.readFileSync(workflowConfigPath, 'utf8'));
    }
  } catch (error) {
    console.warn(`Failed to load workflow config: ${error.message}`);
  }
  
  return null;
}

// Save workflow state
export function saveWorkflowState(workdir, workflowId, state) {
  const workflowDir = path.join(workdir, '.dsh', 'workflows');
  const workflowConfigPath = path.join(workflowDir, `${workflowId}.json`);
  
  // Ensure directory exists
  if (!fs.existsSync(workflowDir)) {
    fs.mkdirSync(workflowDir, { recursive: true });
  }
  
  const stateWithMetadata = {
    ...state,
    updatedAt: new Date().toISOString()
  };
  
  fs.writeFileSync(workflowConfigPath, JSON.stringify(stateWithMetadata, null, 2));
  
  return stateWithMetadata;
}

// Delete workflow state
export function deleteWorkflowState(workdir, workflowId) {
  const workflowConfigPath = path.join(workdir, '.dsh', 'workflows', `${workflowId}.json`);
  
  if (fs.existsSync(workflowConfigPath)) {
    fs.unlinkSync(workflowConfigPath);
    return true;
  }
  
  return false;
}

// List all workflows
export function listWorkflows(workdir) {
  const workflowDir = path.join(workdir, '.dsh', 'workflows');
  
  try {
    if (!fs.existsSync(workflowDir)) {
      return [];
    }
    
    const files = fs.readdirSync(workflowDir);
    return files
      .filter(file => file.endsWith('.json'))
      .map(file => {
        try {
          const content = JSON.parse(fs.readFileSync(path.join(workflowDir, file), 'utf8'));
          return {
            id: file.replace('.json', ''),
            ...content
          };
        } catch (error) {
          console.warn(`Failed to read workflow ${file}: ${error.message}`);
          return { id: file.replace('.json', ''), error: 'corrupted' };
        }
      });
  } catch (error) {
    console.warn(`Failed to list workflows: ${error.message}`);
    return [];
  }
}

// Get workflow directory for artifact storage
export function getWorkflowArtifactDir(workdir, workflowId) {
  const artifactDir = path.join(workdir, '.dsh', 'workflows', workflowId, 'artifacts');
  return artifactDir;
}

// Save workflow artifact
export function saveWorkflowArtifact(workdir, workflowId, name, content) {
  const artifactDir = getWorkflowArtifactDir(workdir, workflowId);
  
  if (!fs.existsSync(artifactDir)) {
    fs.mkdirSync(artifactDir, { recursive: true });
  }
  
  const artifactPath = path.join(artifactDir, name);
  fs.writeFileSync(artifactPath, content);
  
  return artifactPath;
}
