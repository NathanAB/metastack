{{kind:release-age}} | A dependency version published less than the waiting period ago is never installed | Supply-chain defaults: the package manager's waiting period refuses it |
{{kind:install-scripts}} | A dependency's install script runs only once the repository approves that package | Supply-chain defaults: the package manager's install-script setting |
{{kind:update-cooldown}} | Dependency update pull requests wait out a cooldown after each release | Supply-chain defaults: the update bot's cooldown setting |
{{kind:pinned-actions}} | Every CI action is pinned to a full commit | Supply-chain defaults: GitHub's policy requiring actions pinned to a full-length commit SHA |
