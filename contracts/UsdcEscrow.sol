// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice Minimal ERC20 interface (no external libs).
interface IERC20 {
    function transfer(address to, uint256 value) external returns (bool);
    function transferFrom(address from, address to, uint256 value) external returns (bool);
    function approve(address spender, uint256 value) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
    function allowance(address owner, address spender) external view returns (uint256);
}

/// @title UsdcEscrow
/// @notice Simple on-chain escrow for USDC payouts: client deposits, worker accepts, client completes => payout.
/// @dev Designed for autonomous agents: no admin, no disputes, clear events for provable logs.
contract UsdcEscrow {
    IERC20 public immutable usdc;

    enum Status {
        Open,
        Accepted,
        Completed
    }

    struct Task {
        address client;
        address worker;
        uint256 amount; // USDC (6 decimals)
        Status status;
        string mission; // human/agent-readable request
    }

    Task[] public tasks;

    event TaskCreated(uint256 indexed taskId, address indexed client, uint256 amount, string mission);
    event TaskAccepted(uint256 indexed taskId, address indexed worker);
    event TaskCompleted(uint256 indexed taskId, address indexed worker, uint256 amount);

    constructor(address usdcAddress) {
        require(usdcAddress != address(0), "USDC=0");
        usdc = IERC20(usdcAddress);
    }

    /// @notice Convenience getter for agent scripts.
    function taskCount() external view returns (uint256) {
        return tasks.length;
    }

    /// @notice Client creates a task by depositing USDC into escrow.
    function createTask(uint256 amount, string calldata mission) external returns (uint256 taskId) {
        require(amount > 0, "amount=0");
        require(bytes(mission).length > 0, "mission=empty");

        // Transfer USDC from client into escrow.
        _safeTransferFrom(address(usdc), msg.sender, address(this), amount);

        tasks.push(
            Task({client: msg.sender, worker: address(0), amount: amount, status: Status.Open, mission: mission})
        );
        taskId = tasks.length - 1;

        emit TaskCreated(taskId, msg.sender, amount, mission);
    }

    /// @notice Worker accepts an open task.
    function acceptTask(uint256 taskId) external {
        Task storage task = _task(taskId);
        require(task.status == Status.Open, "not open");
        require(msg.sender != task.client, "client cannot accept");

        task.worker = msg.sender;
        task.status = Status.Accepted;

        emit TaskAccepted(taskId, msg.sender);
    }

    /// @notice Client completes task and triggers USDC payout to assigned worker.
    function completeTask(uint256 taskId) external {
        Task storage task = _task(taskId);
        require(task.client == msg.sender, "only client");
        require(task.status == Status.Accepted, "not accepted");
        require(task.worker != address(0), "worker=0");

        // Effects first.
        task.status = Status.Completed;

        // Interactions.
        _safeTransfer(address(usdc), task.worker, task.amount);

        emit TaskCompleted(taskId, task.worker, task.amount);
    }

    function _task(uint256 taskId) internal view returns (Task storage task) {
        require(taskId < tasks.length, "bad taskId");
        task = tasks[taskId];
    }

    /// @dev Safe ERC20 transferFrom with optional return value support.
    function _safeTransferFrom(address token, address from, address to, uint256 value) internal {
        (bool ok, bytes memory data) = token.call(
            abi.encodeWithSelector(IERC20.transferFrom.selector, from, to, value)
        );
        require(ok && (data.length == 0 || abi.decode(data, (bool))), "transferFrom failed");
    }

    /// @dev Safe ERC20 transfer with optional return value support.
    function _safeTransfer(address token, address to, uint256 value) internal {
        (bool ok, bytes memory data) = token.call(abi.encodeWithSelector(IERC20.transfer.selector, to, value));
        require(ok && (data.length == 0 || abi.decode(data, (bool))), "transfer failed");
    }
}
