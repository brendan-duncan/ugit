import React, { useState } from 'react';
import { GitAdapter } from '../git/GitAdapter';
import RemoteBranchContextMenu from './RemoteBranchContextMenu';
import AddRemoteDialog from './AddRemoteDialog';
import EditRemoteDialog from './EditRemoteDialog';
import DeleteRemoteDialog from './DeleteRemoteDialog';
import { convertGitSshToHttps } from '../utils/utils';
import { SelectedItem, RemoteInfo } from './types';
import { shell } from 'electron';
import { clipboard } from '../utils/clipboard';
import './RemoteList.css';

interface RemoteListProps {
  remotes: Array<RemoteInfo>;
  onSelectRemoteBranch?: (branch: SelectedItem) => void;
  selectedItem: SelectedItem | null;
  collapsed: boolean;
  onToggleCollapse: () => void;
  gitAdapter: GitAdapter;
  onRemoteBranchAction?: (action: string, remoteName: string, branchName: string, fullName: string) => void;
  currentBranch?: string;
  onRemoteAdded?: () => void;
  // Changes whenever the set of remote branches does, so cached lists reload.
  refreshKey?: number;
}

interface TreeNode {
  name: string;
  isLeaf: boolean;
  children?: Record<string, TreeNode>;
  fullName?: string;
}

// Helper function to build tree structure from branch names
const buildBranchTree = (branches: Array<string>): Record<string, TreeNode> => {
  const tree: Record<string, TreeNode> = {};
  
  branches.forEach(branch => {
    const parts = branch.split('/');
    let currentLevel = tree;
    
    parts.forEach((part, index) => {
      if (!currentLevel[part]) {
        currentLevel[part] = {
          name: part,
          isLeaf: index === parts.length - 1,
          children: {}
        };
      }
      
      if (index < parts.length - 1) {
        if (!currentLevel[part].children) {
          currentLevel[part].children = {};
        }
        currentLevel = currentLevel[part].children!;
      } else {
        // This is the leaf node (actual branch)
        currentLevel[part].isLeaf = true;
        currentLevel[part].fullName = branch;
      }
    });
  });
  
  return tree;
};

// Recursive component to render tree nodes
const BranchTreeNode: React.FC<{
  node: TreeNode;
  level: number;
  remoteName: string;
  path: string;
  selectedItem: SelectedItem | null;
  onSelectRemoteBranch: (remoteName: string, branchName: string) => void;
  onContextMenu: (e: React.MouseEvent<HTMLDivElement>, remoteName: string, branchName: string) => void;
  expandedFolders: Record<string, boolean>;
  onFolderToggle: (remoteName: string, folderPath: string) => void;
  onRemoteBranchAction?: (action: string, remoteName: string, branchName: string, fullName: string) => void;
}> = ({ node, level, remoteName, path, selectedItem, onSelectRemoteBranch, onContextMenu, expandedFolders, onFolderToggle, onRemoteBranchAction }) => {
  const fullPath = path ? `${path}/${node.name}` : node.name;
  const folderKey = `${remoteName}/${fullPath}`;
  const isExpanded = expandedFolders[folderKey];
  
  const isSelected = selectedItem &&
                    selectedItem.type === 'remote-branch' &&
                    selectedItem.remoteName === remoteName &&
                    selectedItem.branchName === node.fullName;
  
  return (
    <div>
      <div
        className={`remote-branch-item ${isSelected ? 'selected' : ''}`}
        style={{ paddingLeft: `${level * 16 + 8}px` }}
        onClick={() => {
          if (node.isLeaf && node.fullName) {
            onSelectRemoteBranch(remoteName, node.fullName);
          } else {
            onFolderToggle(remoteName, fullPath);
          }
        }}
        onDoubleClick={(e) => {
          e.stopPropagation();
          if (node.isLeaf && node.fullName && onRemoteBranchAction) {
            const fullName = `${remoteName}/${node.fullName}`;
            onRemoteBranchAction('checkout', remoteName, node.fullName, fullName);
          }
        }}
        onContextMenu={node.isLeaf && node.fullName ? (e) => onContextMenu(e, remoteName, node.fullName) : undefined}
      >
        <span className="remote-branch-icon">
          {node.isLeaf ? '🌿' : (isExpanded ? '📂' : '📁')}
        </span>
        <span className={`remote-branch-name ${node.isLeaf ? '' : 'folder-name'}`}>
          {node.name}
        </span>
        {!node.isLeaf && (
          <span className="folder-toggle">
            {isExpanded ? '▼' : '▶'}
          </span>
        )}
      </div>
      
      {!node.isLeaf && isExpanded && node.children && (
        <div>
          {Object.values(node.children)
            .sort((a, b) => {
              // Sort folders first, then leaves, then alphabetically
              if (a.isLeaf !== b.isLeaf) {
                return a.isLeaf ? 1 : -1;
              }
              return a.name.localeCompare(b.name);
            })
            .map((childNode, index) => (
              <BranchTreeNode
                key={`${fullPath}/${childNode.name}`}
                node={childNode}
                level={level + 1}
                remoteName={remoteName}
                path={fullPath}
                selectedItem={selectedItem}
                onSelectRemoteBranch={onSelectRemoteBranch}
                onContextMenu={onContextMenu}
                expandedFolders={expandedFolders}
                onFolderToggle={onFolderToggle}
                onRemoteBranchAction={onRemoteBranchAction}
              />
            ))}
        </div>
      )}
    </div>
  );
};

function RemoteList({ remotes, onSelectRemoteBranch, selectedItem, collapsed, onToggleCollapse, gitAdapter, onRemoteBranchAction, currentBranch, onRemoteAdded, refreshKey = 0 }: RemoteListProps) {
  const [expandedRemotes, setExpandedRemotes] = useState<Record<string, boolean>>({});
  const [remoteBranchesCache, setRemoteBranchesCache] = useState<Record<string, Array<string>>>({});
  const [remoteBranchesTreeCache, setRemoteBranchesTreeCache] = useState<Record<string, Record<string, TreeNode>>>({});
  const [loadingRemotes, setLoadingRemotes] = useState<Record<string, boolean>>({});
  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({});
  const [contextMenu, setContextMenu] = useState(null);
  const [showAddRemoteDialog, setShowAddRemoteDialog] = useState(false);
  const [showEditRemoteDialog, setShowEditRemoteDialog] = useState(false);
  const [showDeleteRemoteDialog, setShowDeleteRemoteDialog] = useState(false);
  const [remoteActionMenu, setRemoteActionMenu] = useState<{ x: number; y: number; remote: RemoteInfo } | null>(null);
  const [branchFilter, setBranchFilter] = useState('');

  const contextMenuRef = { current: null };

  const handleRemoteToggle = async (remoteName: string) => {
    const isCurrentlyExpanded = expandedRemotes[remoteName];

    if (isCurrentlyExpanded) {
      // Collapse the remote
      setExpandedRemotes(prev => ({
        ...prev,
        [remoteName]: false
      }));
    } else {
      // Expand the remote and load branches if not cached
      setExpandedRemotes(prev => ({
        ...prev,
        [remoteName]: true
      }));

      // Load branches if not already cached
      if (!remoteBranchesCache[remoteName] && !loadingRemotes[remoteName])
        loadRemoteBranches(remoteName);
    }
  };

  const loadRemoteBranches = async (remoteName: string, quiet = false) => {
    // A quiet reload keeps the current list on screen instead of a spinner.
    if (!quiet) {
      setLoadingRemotes(prev => ({
        ...prev,
        [remoteName]: true
      }));
    }

    try {
      console.log(`Loading branches for remote: ${remoteName}`);
      const branches = await gitAdapter.raw(['branch', '-r', '--format=%(refname:short)', '--list']);

      // Filter branches for this remote and clean up names
      const remoteBranches = branches
        .split('\n')
        .filter(branch => branch.trim().startsWith(`${remoteName}/`))
        .map(branch => branch.trim())
        .map(branch => branch.replace(`${remoteName}/`, '')); // Remove remote prefix

      setRemoteBranchesCache(prev => ({
        ...prev,
        [remoteName]: remoteBranches
      }));
      
      // Build tree structure for hierarchical display
      const tree = buildBranchTree(remoteBranches);
      setRemoteBranchesTreeCache(prev => ({
        ...prev,
        [remoteName]: tree
      }));

      console.log(`Loaded ${remoteBranches.length} branches for remote: ${remoteName}`);
    } catch (error) {
      console.error(`Failed to load branches for remote ${remoteName}:`, error);
      // Set empty array to prevent retry attempts
      setRemoteBranchesCache(prev => ({
        ...prev,
        [remoteName]: []
      }));
    } finally {
      setLoadingRemotes(prev => ({
        ...prev,
        [remoteName]: false
      }));
    }
  };

  const handleRemoteBranchSelect = (remoteName: string, branchName: string) => {
    if (onSelectRemoteBranch) {
      onSelectRemoteBranch({
        type: 'remote-branch',
        remoteName,
        branchName,
        fullName: `${remoteName}/${branchName}`
      });
    }
  };

  const handleFolderToggle = (remoteName: string, folderPath: string) => {
    const key = `${remoteName}/${folderPath}`;
    setExpandedFolders(prev => ({
      ...prev,
      [key]: !prev[key]
    }));
  };

  const handleRemoteBranchContextMenu = async (e: React.MouseEvent<HTMLDivElement>, remoteName: string, branchName: string) => {
    e.preventDefault();
    e.stopPropagation();

    const fullName = `${remoteName}/${branchName}`;
    // Read before the await: React may reuse the event's target afterwards.
    const rect = e.currentTarget.getBoundingClientRect();

    // Whether the current branch tracks this remote branch, on whichever remote.
    let isTracking = false;
    if (currentBranch) {
      const upstream = await gitAdapter.getBranchUpstream(currentBranch).catch(() => null);
      isTracking = !!upstream && upstream.remote === remoteName && upstream.branch === branchName;
    }

    setContextMenu({
      x: rect.left,
      y: rect.top + rect.height,
      remoteName,
      branchName,
      fullName,
      currentBranch: currentBranch || '',
      isTracking
    });
  };

  const handleContextMenuAction = (action: string) => {
    if (onRemoteBranchAction) {
      onRemoteBranchAction(action, contextMenu?.remoteName ?? '', contextMenu?.branchName ?? '', contextMenu?.fullName ?? '');
    }
    setContextMenu(null);
  };

  const handleAddRemote = async (name: string, url: string) => {
    try {
      console.log(`Adding remote: ${name} with URL: ${url}`);
      await gitAdapter.addRemote(name, url);
      console.log(`Successfully added remote: ${name}`);
      
      if (onRemoteAdded) {
        onRemoteAdded();
      }
    } catch (error) {
      console.error(`Failed to add remote ${name}:`, error);
      throw error;
    }
  };

  const handleRemoteActionMenu = (e: React.MouseEvent<HTMLButtonElement>, remote: RemoteInfo) => {
    e.preventDefault();
    e.stopPropagation();
    
    const rect = e.currentTarget.getBoundingClientRect();
    setRemoteActionMenu({
      x: rect.left,
      y: rect.bottom + 4,
      remote
    });
  };

  const handleEditRemote = async (name: string, url: string) => {
    try {
      console.log(`Editing remote: ${name} with URL: ${url}`);
      await gitAdapter.editRemote(name, url);
      console.log(`Successfully edited remote: ${name}`);
      
      if (onRemoteAdded) {
        onRemoteAdded();
      }
    } catch (error) {
      console.error(`Failed to edit remote ${name}:`, error);
      throw error;
    }
  };

  const handleDeleteRemote = async (name: string) => {
    try {
      console.log(`Deleting remote: ${name}`);
      await gitAdapter.removeRemote(name);
      console.log(`Successfully deleted remote: ${name}`);
      
      if (onRemoteAdded) {
        onRemoteAdded();
      }
    } catch (error) {
      console.error(`Failed to delete remote ${name}:`, error);
      throw error;
    }
  };

  const handleRemoteAction = (action: string) => {
    const remote = remoteActionMenu?.remote;
    if (!remote)
      return;

    setRemoteActionMenu(null);

    switch (action) {
      case 'edit':
        setShowEditRemoteDialog(true);
        break;
      case 'delete':
        setShowDeleteRemoteDialog(true);
        break;
      case 'open':
        if (remote.url) {
          const httpsUrl = convertGitSshToHttps(remote.url);
          shell.openExternal(httpsUrl);
        }
        break;
      case 'copy':
        if (remote.url) {
          const httpsUrl = convertGitSshToHttps(remote.url);
          clipboard.writeText(httpsUrl);
        }
        break;
    }
  };

  // Remote branches changed (a fetch, or a push that made one): reload the lists
  // being shown and forget the rest so they load fresh when expanded.
  const prevRefreshKey = React.useRef(refreshKey);
  React.useEffect(() => {
    if (refreshKey === prevRefreshKey.current)
      return;
    prevRefreshKey.current = refreshKey;
    for (const remoteName of Object.keys(remoteBranchesCache)) {
      if (expandedRemotes[remoteName])
        loadRemoteBranches(remoteName, true);
    }
    setRemoteBranchesCache(prev => {
      const next: Record<string, Array<string>> = {};
      for (const name of Object.keys(prev)) {
        if (expandedRemotes[name])
          next[name] = prev[name];
      }
      return next;
    });
  }, [refreshKey]);

  // Close context menus when clicking outside
  React.useEffect(() => {
    const handleClick = () => {
      setContextMenu(null);
      setRemoteActionMenu(null);
    };
    
    if (contextMenu || remoteActionMenu) {
      document.addEventListener('click', handleClick);
      return () => document.removeEventListener('click', handleClick);
    }
  }, [contextMenu, remoteActionMenu]);

  return (
    <div className="remote-list">
      <div className="panel-header">
        <h3>Remotes</h3>
        <div className="panel-header-buttons">
          <button className="add-button" onClick={() => setShowAddRemoteDialog(true)} title="Add Remote">
            <span>+</span>
          </button>
          <button className="collapse-button" onClick={onToggleCollapse} title={collapsed ? "Expand" : "Collapse"}>
            {collapsed ? '▶' : '▼'}
          </button>
        </div>
      </div>
      {!collapsed && (
        <>
          <div className="remote-filter">
            <input
              type="text"
              placeholder="Filter branches..."
              value={branchFilter}
              onChange={(e) => setBranchFilter(e.target.value)}
              className="remote-filter-input"
            />
          </div>
          <div className="remote-list-content">
          {(!remotes || remotes.length === 0) ? (
            <div className="remote-list-empty">No remotes found</div>
          ) : (
            remotes.map((remote) => (
            <div key={remote.name} className="remote-item">
              <div
                className="remote-header"
                onClick={() => handleRemoteToggle(remote.name)}
              >
                <span className="remote-toggle-icon">
                  {expandedRemotes[remote.name] ? '▼' : '▶'}
                </span>
                <span className="remote-icon">🌐</span>
                <span className="remote-name">{remote.name}</span>
                <span className="remote-url" title={remote.url}>{remote.url}</span>
                <button
                  className="remote-action-button"
                  onClick={(e) => handleRemoteActionMenu(e, remote)}
                  title="Remote Actions"
                >
                  <span>...</span>
                </button>
              </div>

              {expandedRemotes[remote.name] && (
                <div className="remote-branches">
                  {loadingRemotes[remote.name] ? (
                    <div className="loading-branches">Loading branches...</div>
                  ) : remoteBranchesTreeCache[remote.name] ? (
                    (() => {
                      // Filter branches if filter is active
                      let treeToDisplay = remoteBranchesTreeCache[remote.name];

                      if (branchFilter.trim()) {
                        const filterLower = branchFilter.toLowerCase();
                        const filteredBranches = remoteBranchesCache[remote.name]?.filter(branch =>
                          branch.toLowerCase().includes(filterLower)
                        ) || [];
                        treeToDisplay = buildBranchTree(filteredBranches);
                      }

                      return Object.keys(treeToDisplay).length > 0 ? (
                        Object.values(treeToDisplay)
                          .sort((a, b) => {
                            // Sort folders first, then leaves, then alphabetically
                            if (a.isLeaf !== b.isLeaf) {
                              return a.isLeaf ? 1 : -1;
                            }
                            return a.name.localeCompare(b.name);
                          })
                          .map((node) => (
                            <BranchTreeNode
                              key={node.name}
                              node={node}
                              level={0}
                              remoteName={remote.name}
                              path=""
                              selectedItem={selectedItem}
                              onSelectRemoteBranch={handleRemoteBranchSelect}
                              onContextMenu={handleRemoteBranchContextMenu}
                              expandedFolders={expandedFolders}
                              onFolderToggle={handleFolderToggle}
                              onRemoteBranchAction={onRemoteBranchAction}
                            />
                          ))
                      ) : (
                        <div className="no-branches">No branches found</div>
                      );
                    })()
                  ) : (
                    <div className="branches-placeholder">Click to load branches</div>
                  )}
                </div>
              )}
            </div>
          )))}
        </div>
        </>
      )}

      {contextMenu && (
        <RemoteBranchContextMenu
          remoteName={contextMenu.remoteName}
          branchName={contextMenu.branchName}
          fullName={contextMenu.fullName}
          currentBranch={contextMenu.currentBranch}
          isTracking={contextMenu.isTracking}
          onCheckout={() => handleContextMenuAction('checkout')}
          onPull={() => handleContextMenuAction('pull')}
          onMerge={() => handleContextMenuAction('merge')}
          onNewBranch={() => handleContextMenuAction('new-branch')}
          onNewTag={() => handleContextMenuAction('new-tag')}
          onDelete={() => handleContextMenuAction('delete')}
          onCopyName={() => handleContextMenuAction('copy-name')}
          onClose={() => setContextMenu(null)}
          position={{ x: contextMenu.x, y: contextMenu.y }}
        />
      )}

      {showAddRemoteDialog && (
        <AddRemoteDialog
          onClose={() => setShowAddRemoteDialog(false)}
          onAddRemote={handleAddRemote}
          onTestConnection={(url) => gitAdapter.testRemoteConnection(url)}
        />
      )}

      {showEditRemoteDialog && (
        <EditRemoteDialog
          onClose={() => setShowEditRemoteDialog(false)}
          onEditRemote={handleEditRemote}
          currentName={remoteActionMenu?.remote?.name}
          currentUrl={remoteActionMenu?.remote?.url}
        />
      )}

      {showDeleteRemoteDialog && (
        <DeleteRemoteDialog
          onClose={() => setShowDeleteRemoteDialog(false)}
          onDeleteRemote={handleDeleteRemote}
          remoteName={remoteActionMenu?.remote?.name}
          remoteUrl={remoteActionMenu?.remote?.url}
        />
      )}

      {remoteActionMenu && (
        <div 
          className="remote-action-menu"
          style={{ left: `${remoteActionMenu.x}px`, top: `${remoteActionMenu.y}px` }}
        >
          <div 
            className="remote-action-menu-item"
            onClick={() => handleRemoteAction('edit')}
          >
            Edit Remote
          </div>
          <div 
            className="remote-action-menu-item"
            onClick={() => handleRemoteAction('delete')}
          >
            Delete Remote
          </div>
          <div className="remote-action-menu-item-separator"></div>
          <div 
            className="remote-action-menu-item"
            onClick={() => handleRemoteAction('open')}
          >
            Open Remote in Browser
          </div>
          <div 
            className="remote-action-menu-item"
            onClick={() => handleRemoteAction('copy')}
          >
            Copy Remote Address
          </div>
        </div>
      )}
    </div>
  );
}

export default RemoteList;
