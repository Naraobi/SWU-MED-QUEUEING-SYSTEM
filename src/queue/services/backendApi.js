import { API_URL } from './apiBase';
import { offlineFetch } from './offlineFetch';
import { getOfflineData, saveOfflineData } from './offlineStorage';
import { getAuditActorHeaders } from './auditActor';
import { authorizedFetch as fetch } from './authorizedFetch';

async function applyDepartmentCache(action, department) {
  const envelope = await getOfflineData('api:departments');
  const rows = Array.isArray(envelope?.data) ? [...envelope.data] : [];
  const id = String(department.department_id);
  const index = rows.findIndex((row) => String(row.department_id) === id);
  if (action === 'delete') {
    if (index >= 0) rows.splice(index, 1);
  } else if (index >= 0) {
    rows[index] = { ...rows[index], ...department, _offline_pending: true };
  } else {
    rows.push({ ...department, _offline_pending: true });
  }
  await saveOfflineData('api:departments', { ...(envelope || { success: true }), data: rows });
}

async function applyUserCache(action, user) {
  const envelope = await getOfflineData('api:users');
  const rows = Array.isArray(envelope?.data) ? [...envelope.data] : [];
  const id = String(user.user_id || user._offline_id || '');
  const index = rows.findIndex((row) => String(row.user_id || row.uid || row._offline_id) === id);
  if (action === 'delete') {
    if (index >= 0) rows.splice(index, 1);
  } else if (index >= 0) {
    rows[index] = { ...rows[index], ...user, _offline_pending: true };
  } else {
    rows.push({ ...user, _offline_pending: true });
  }
  await saveOfflineData('api:users', { ...(envelope || { success: true }), data: rows });
}

// =====================================================
// DEPARTMENT API
// =====================================================

export async function getDepartments() {
  const url = `${API_URL}/departments`;
  const response = await offlineFetch(url, {}, { cacheKey: 'api:departments' });
  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message || "Failed to retrieve departments"
    );
  }

  return result.data;
}

export async function getDepartmentById(departmentId) {
  if (!departmentId) {
    throw new Error("Department ID is required");
  }

  const response = await fetch(
    `${API_URL}/departments/${encodeURIComponent(departmentId)}`
  );

  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message || "Failed to retrieve department"
    );
  }

  return result.data;
}

export async function createDepartment(department) {
  if (!department) {
    throw new Error("Department data is required");
  }

  const payload = { ...department, department_id: department.department_id || crypto.randomUUID() };
  const response = await offlineFetch(`${API_URL}/departments`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...getAuditActorHeaders(),
    },
    body: JSON.stringify(payload),
  }, { queueOnFailure: true, optimisticData: payload });

  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message || "Failed to create department"
    );
  }

  if (result.pending_sync) await applyDepartmentCache('create', payload);
  return result.data;
}

// Read-only: service time the wait estimator is using per department
// ({ department_id, est_time, service_minutes, sample_count, real_data_share }).
export async function getDepartmentServiceTimes() {
  const response = await fetch(`${API_URL}/departments/service-times`, {
    cache: "no-store",
  });
  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(result.message || "Failed to load service times");
  }

  return result.data;
}

export async function updateDepartment(departmentId, department) {
  if (!departmentId) {
    throw new Error("Department ID is required");
  }

  if (!department) {
    throw new Error("Department data is required");
  }

  const response = await offlineFetch(
    `${API_URL}/departments/${encodeURIComponent(departmentId)}`,
    {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        ...getAuditActorHeaders(),
      },
      body: JSON.stringify(department),
    },
    { queueOnFailure: true, optimisticData: { ...department, department_id: departmentId } }
  );

  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message || "Failed to update department"
    );
  }

  if (result.pending_sync) await applyDepartmentCache('update', { ...department, department_id: departmentId });
  return result.data;
}

export async function deleteDepartment(departmentId) {
  if (!departmentId) {
    throw new Error("Department ID is required");
  }

  const response = await offlineFetch(
    `${API_URL}/departments/${encodeURIComponent(departmentId)}`,
    {
      method: "DELETE",
      headers: {
        ...getAuditActorHeaders(),
      },
    },
    { queueOnFailure: true, optimisticData: { department_id: departmentId } }
  );

  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message || "Failed to delete department"
    );
  }

  if (result.pending_sync) await applyDepartmentCache('delete', { department_id: departmentId });
  return result;
}

// =====================================================
// RESET / BULK DELETE DEPARTMENTS
// =====================================================

export async function resetDepartments(departmentIds) {
  if (
    !Array.isArray(departmentIds) ||
    departmentIds.length === 0
  ) {
    throw new Error("No departments selected for reset.");
  }

  const results = [];

  for (const departmentId of departmentIds) {
    if (!departmentId) {
      continue;
    }

    results.push(await deleteDepartment(departmentId));
  }

  return {
    success: true,
    message: "Selected departments deleted successfully.",
    data: results,
  };
}

// Backward compatibility for older components
export const resetDepartmentIds = resetDepartments;

// =====================================================
// KIOSK API
// =====================================================
export async function remotelyUnlockKiosk(firebaseUser, kioskId, pin) {
  if (!firebaseUser) {
    throw new Error("Firebase user is required");
  }

  if (!kioskId) {
    throw new Error("Kiosk ID is required");
  }

  if (!/^\d{6}$/.test(String(pin || ""))) {
    throw new Error("Security PIN must be exactly 6 digits");
  }

  const token = await firebaseUser.getIdToken();

  const response = await fetch(
    `${API_URL}/kiosks/${encodeURIComponent(kioskId)}/remote-unlock`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ pin }),
    }
  );

  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message || "Failed to remotely unlock kiosk"
    );
  }

  return result;
}
export async function getKiosks() {
  // The patient kiosk picker must reflect the current server state. Do not
  // serve a cached kiosk list when this request fails.
  const response = await fetch(`${API_URL}/kiosks`);
  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message || "Failed to retrieve kiosks"
    );
  }

  return result.data;
}

export async function getKioskById(kioskId) {
  if (!kioskId) {
    throw new Error("Kiosk ID is required");
  }

  const response = await fetch(
    `${API_URL}/kiosks/${encodeURIComponent(kioskId)}`
  );

  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message || "Failed to retrieve kiosk"
    );
  }

  return result.data;
}

export async function createKiosk(kiosk) {
  if (!kiosk) {
    throw new Error("Kiosk data is required");
  }

  const response = await fetch(`${API_URL}/kiosks`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...getAuditActorHeaders(),
    },
    body: JSON.stringify(kiosk),
  });

  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message || "Failed to create kiosk"
    );
  }

  return result.data;
}

export async function updateKiosk(kioskId, kiosk) {
  if (!kioskId) {
    throw new Error("Kiosk ID is required");
  }

  if (!kiosk) {
    throw new Error("Kiosk data is required");
  }

  const response = await fetch(
    `${API_URL}/kiosks/${encodeURIComponent(kioskId)}`,
    {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        ...getAuditActorHeaders(),
      },
      body: JSON.stringify(kiosk),
    }
  );

  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message || "Failed to update kiosk"
    );
  }

  return result.data;
}

export async function deleteKiosk(kioskId) {
  if (!kioskId) {
    throw new Error("Kiosk ID is required");
  }

  const response = await fetch(
    `${API_URL}/kiosks/${encodeURIComponent(kioskId)}`,
    {
      method: "DELETE",
      headers: {
        ...getAuditActorHeaders(),
      },
    }
  );

  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message || "Failed to delete kiosk"
    );
  }

  return result;
}

// =====================================================
// ROLE API
// =====================================================

export async function getRoles() {
  const response = await offlineFetch(`${API_URL}/roles`, {}, { cacheKey: 'api:roles' });
  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message || "Failed to retrieve roles"
    );
  }

  return result.data;
}

export async function getRoleById(roleId) {
  if (!roleId) {
    throw new Error("Role ID is required");
  }

  const response = await fetch(
    `${API_URL}/roles/${encodeURIComponent(roleId)}`
  );

  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message || "Failed to retrieve role"
    );
  }

  return result.data;
}

export async function createRole(role) {
  if (!role) {
    throw new Error("Role data is required");
  }

  const response = await fetch(`${API_URL}/roles`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...getAuditActorHeaders(),
    },
    body: JSON.stringify({
      role_id: role.role_id,
      role: role.role,
      role_name: role.role_name,
      description: role.description || "",
      status: role.status || "active",
      permissions: Array.isArray(role.permissions)
        ? role.permissions
        : [],
    }),
  });

  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message || "Failed to create role"
    );
  }

  return result.data;
}

export async function updateRole(roleId, role) {
  if (!roleId) {
    throw new Error("Role ID is required");
  }

  if (!role) {
    throw new Error("Role data is required");
  }

  const response = await fetch(
    `${API_URL}/roles/${encodeURIComponent(roleId)}`,
    {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        ...getAuditActorHeaders(),
      },
      body: JSON.stringify({
        role: role.role,
        role_name: role.role_name,
        description: role.description || "",
        status: role.status || "active",
        permissions: Array.isArray(role.permissions)
          ? role.permissions
          : [],
      }),
    }
  );

  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message || "Failed to update role"
    );
  }

  return result.data;
}

export async function deleteRole(roleId) {
  if (!roleId) {
    throw new Error("Role ID is required");
  }

  const response = await fetch(
    `${API_URL}/roles/${encodeURIComponent(roleId)}`,
    {
      method: "DELETE",
      headers: {
        ...getAuditActorHeaders(),
      },
    }
  );

  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message || "Failed to delete role"
    );
  }

  return result;
}


// =====================================================
// STAFF TERMINAL SESSION API
// =====================================================

export async function assignTerminal(terminalId, staffId) {
  if (!terminalId) {
    throw new Error("Terminal ID is required");
  }

  if (!staffId) {
    throw new Error("Staff ID is required");
  }

  const response = await fetch(
    `${API_URL}/counters/${encodeURIComponent(
      terminalId
    )}/assign`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...getAuditActorHeaders(),
      },
      body: JSON.stringify({
        staff_id: staffId,
      }),
    }
  );

  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message || "Failed to assign terminal"
    );
  }

  return result.data;
}

export async function releaseTerminal(terminalId, staffId) {
  if (!terminalId) {
    throw new Error("Terminal ID is required");
  }

  if (!staffId) {
    throw new Error("Staff ID is required");
  }

  const response = await fetch(
    `${API_URL}/counters/${encodeURIComponent(
      terminalId
    )}/release`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...getAuditActorHeaders(),
      },
      body: JSON.stringify({
        staff_id: staffId,
      }),
    }
  );

  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message || "Failed to release terminal"
    );
  }

  const data = result.data ?? {};

  /*
  The release is scoped to one staff member, so the endpoint can also
  answer "that terminal was not assigned to this staff member". That is
  a handled request rather than a transport failure, so it arrives with
  a 200 and success: true.

  Normalise the outcome onto the returned object so a no-op release can
  never be read as a successful one by a caller that forgets to look.
  */
  return {
    ...data,

    released:
      data.released === true,
  };
}

export async function getStaffTerminal(staffId) {
  if (!staffId) {
    throw new Error("Staff ID is required");
  }

  const response = await fetch(
    `${API_URL}/counters/staff/${encodeURIComponent(staffId)}`
  );

  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message || "Failed to retrieve staff terminal"
    );
  }

  return result.data;
}

// =====================================================
// PATIENT API
// =====================================================

export async function getPatientDepartments(kioskId) {
  if (!kioskId) {
    throw new Error("Kiosk ID is required");
  }

  const response = await offlineFetch(
    `${API_URL}/patients/departments/${encodeURIComponent(kioskId)}`,
    {},
    { cacheKey: `api:patient-departments:${kioskId}` }
  );

  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message || "Failed to retrieve patient departments"
    );
  }

  return result.data;
}

export async function getPublicKiosks() {
  const response = await fetch(`${API_URL}/patients/public-kiosks`, { cache: "no-store" });
  const result = await response.json();
  if (!response.ok || !result.success) {
    throw new Error(result.message || "Failed to retrieve public kiosks");
  }
  return Array.isArray(result.data) ? result.data : [];
}

export async function getPublicKioskQueue(kioskId) {
  if (!kioskId) throw new Error("Kiosk ID is required");
  const response = await fetch(
    `${API_URL}/patients/display-queue/${encodeURIComponent(kioskId)}`,
    { cache: "no-store" }
  );
  const result = await response.json();
  if (!response.ok || !result.success) {
    throw new Error(result.message || "Failed to retrieve display queue");
  }
  return Array.isArray(result.data) ? result.data : [];
}

export async function createPatientQueue(queueData) {
  if (!queueData) {
    throw new Error("Queue data is required");
  }

  const clientQueueId = queueData.client_queue_id || crypto.randomUUID();
  const payload = { ...queueData, client_queue_id: clientQueueId };
  const response = await offlineFetch(`${API_URL}/patients/queue`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  }, {
    queueOnFailure: true,
    operationType: 'CREATE_PATIENT_QUEUE',
    localId: clientQueueId,
    operationPayload: payload,
    optimisticData: { queue_id: clientQueueId, pending_sync: true },
  });

  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message || "Failed to create patient queue"
    );
  }

  return result.pending_sync ? { ...result.data, queue_id: clientQueueId, pending_sync: true } : result.data;
}

export async function getQueueTicket(queueId) {
  if (!queueId) {
    throw new Error("Queue ID is required");
  }

  const response = await fetch(
    `${API_URL}/patients/queue/${encodeURIComponent(queueId)}`
  );

  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message || "Failed to retrieve queue ticket"
    );
  }

  return result.data;
}

// With queueId, the server returns that ticket's own estimate
// (estimated_wait_seconds/_minutes, people_ahead); without it, the estimate
// for a new ticket, as a priority ticket when { priority: true }.
// Always fetched fresh; the saved copy is only used when offline.
export async function getWaitingCount(departmentId, queueId, { priority = false } = {}) {
  if (!departmentId) {
    throw new Error("Department ID is required");
  }

  const params = new URLSearchParams();
  if (queueId) params.set("queueId", queueId);
  if (priority) params.set("priority", "1");
  const query = params.toString() ? `?${params}` : "";

  const response = await offlineFetch(
    `${API_URL}/patients/waiting-count/${encodeURIComponent(
      departmentId
    )}${query}`,
    { cache: "no-store" },
    { cacheKey: `api:waiting-count:${departmentId}${query}` }
  );

  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message || "Failed to retrieve waiting count"
    );
  }

  return result.data;
}

// =====================================================
// STAFF QUEUE API
// =====================================================

export async function fetchQueueState(departmentPrefix, options = {}) {
  if (!departmentPrefix) {
    throw new Error("Department prefix is required");
  }

  const params = new URLSearchParams();
  if (options.start) params.set("start", options.start);
  if (options.end) params.set("end", options.end);
  if (options.terminalId) params.set("terminalId", options.terminalId);

  const query = params.toString();
  const url = `${API_URL}/staff-queue/state/${encodeURIComponent(departmentPrefix)}${query ? `?${query}` : ""}`;

  const response = await fetch(url);

  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message || "Failed to retrieve queue state"
    );
  }

  return result.data;
}

export async function callNextPatient(departmentPrefix, terminalId) {
  if (!departmentPrefix) {
    throw new Error("Department prefix is required");
  }

  const response = await fetch(
    `${API_URL}/staff-queue/call-next/${encodeURIComponent(
      departmentPrefix
    )}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ terminalId }),
    }
  );

  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message || "Failed to call next patient"
    );
  }

  return result.data;
}

export async function startService(departmentPrefix, terminalId) {
  if (!departmentPrefix) {
    throw new Error("Department prefix is required");
  }

  const response = await fetch(
    `${API_URL}/staff-queue/start-service/${encodeURIComponent(
      departmentPrefix
    )}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ terminalId }),
    }
  );

  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message || "Failed to start service"
    );
  }

  return result.data;
}

export async function markPatientArrived(departmentPrefix, terminalId) {
  if (!departmentPrefix) {
    throw new Error("Department prefix is required");
  }

  const response = await fetch(
    `${API_URL}/staff-queue/arrived/${encodeURIComponent(
      departmentPrefix
    )}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ terminalId }),
    }
  );

  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message || "Failed to mark patient as arrived"
    );
  }

  return result.data;
}

export async function recallCurrentPatient(departmentPrefix, terminalId) {
  if (!departmentPrefix) {
    throw new Error("Department prefix is required");
  }

  const response = await fetch(
    `${API_URL}/staff-queue/recall/${encodeURIComponent(
      departmentPrefix
    )}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ terminalId }),
    }
  );

  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message || "Failed to recall patient"
    );
  }

  return result.data;
}

export async function completeCurrentPatient(departmentPrefix, terminalId) {
  if (!departmentPrefix) {
    throw new Error("Department prefix is required");
  }

  const response = await fetch(
    `${API_URL}/staff-queue/complete/${encodeURIComponent(
      departmentPrefix
    )}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...getAuditActorHeaders(),
      },
      body: JSON.stringify({ terminalId }),
    }
  );

  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message || "Failed to complete patient"
    );
  }

  return result.data;
}

export async function getTrackerTicket(queueId) {
  if (!queueId) {
    throw new Error("Queue ID is required")
  }

  const response = await fetch(
    `${API_URL}/tracker/${encodeURIComponent(queueId)}`
  )

  const result = await response.json()

  if (!response.ok || !result.success) {
    throw new Error(
      result.message || "Failed to retrieve tracker data"
    )
  }

  return result.data
}


export async function skipCurrentPatient(departmentPrefix) {
  if (!departmentPrefix) {
    throw new Error("Department prefix is required");
  }

  const response = await fetch(
    `${API_URL}/staff-queue/cancel/${encodeURIComponent(
      departmentPrefix
    )}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...getAuditActorHeaders(),
      },
    }
  );

  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message || "Failed to cancel patient"
    );
  }

  return result.data;
}

// =====================================================
// RESET DEPARTMENT QUEUE
// =====================================================

/*
| Clears every patient still in TODAY's queue for one department - the
| waiting list plus anything already called or being served. History is
| kept; affected tickets are marked 'reset' so they stop counting as
| waiting, serving, completed or skipped.
|
| Takes a Firebase user because the endpoint is auth-gated
| (admin / superadmin), unlike the other staff-queue calls.
*/
export async function resetQueue(firebaseUser, departmentPrefix) {
  if (!firebaseUser) {
    throw new Error("Firebase user is required");
  }

  if (!departmentPrefix) {
    throw new Error("Department prefix is required");
  }

  const token = await firebaseUser.getIdToken();

  const response = await fetch(
    `${API_URL}/staff-queue/reset/${encodeURIComponent(
      departmentPrefix
    )}`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
    }
  );

  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message || "Failed to reset queue"
    );
  }

  return result.data;
}

export async function fetchQueueHistory(
  departmentId,
  options = {}
) {
  if (!departmentId) {
    throw new Error("Department ID is required");
  }

  const params = new URLSearchParams();

  if (options.search) {
    params.set("search", options.search);
  }

  if (options.status) {
    params.set("status", options.status);
  }

  if (options.range) {
    params.set("range", options.range);
  }

  const queryString = params.toString();

  const response = await fetch(
    `${API_URL}/staff-queue/history/${encodeURIComponent(
      departmentId
    )}${queryString ? `?${queryString}` : ""}`
  );

  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message || "Failed to retrieve queue history"
    );
  }

  return result.data;
}

export async function fetchNotifications(departmentPrefix) {
  if (!departmentPrefix) {
    return [];
  }

  const response = await fetch(
    `${API_URL}/staff-queue/notifications/${encodeURIComponent(
      departmentPrefix
    )}`
  );

  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message || "Failed to retrieve notifications"
    );
  }

  return result.data;
}

export async function markAllNotificationsRead() {
  const response = await fetch(
    `${API_URL}/staff-queue/notifications/read-all`,
    {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
      },
    }
  );

  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message || "Failed to update notifications"
    );
  }

  return result.data;
}
// =====================================================
// USER MANAGEMENT API
// =====================================================

export async function createUser(userData) {
  if (!userData) {
    throw new Error("User data is required");
  }

  const localId = crypto.randomUUID();
  const payload = { ...userData, user_id: localId, client_sync_id: localId };
  const response = await offlineFetch(`${API_URL}/users`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...getAuditActorHeaders(),
    },
    body: JSON.stringify(payload),
  }, {
    queueOnFailure: true,
    optimisticData: { ...payload, user_id: localId, _offline_id: localId },
    syncMeta: { cacheKey: 'api:users', localId },
  });

  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message ||
        result.error ||
        "Failed to create user"
    );
  }

  if (result.pending_sync) await applyUserCache('create', { ...result.data, user_id: localId, _offline_id: localId });
  return result.data;
}
export async function deleteUser(userId, deletionReason = "") {
  if (!userId) {
    throw new Error("User ID is required");
  }

  const response = await offlineFetch(
    `${API_URL}/users/${encodeURIComponent(userId)}`,
    {
      method: "DELETE",
      headers: {
        "Content-Type": "application/json",
        ...getAuditActorHeaders(),
      },
      body: JSON.stringify({
        deletion_reason: deletionReason,
      }),
    },
    { queueOnFailure: true, optimisticData: { user_id: userId } }
  );

  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message ||
        result.error ||
        "Failed to delete user"
    );
  }

  if (result.pending_sync) await applyUserCache('delete', { user_id: userId });
  return result;
}
export async function getUsers() {
  const response = await offlineFetch(`${API_URL}/users`, {}, { cacheKey: 'api:users' });
  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message || "Failed to retrieve users"
    );
  }

  return result.data;
}

export async function updateUser(userId, userData) {
  if (!userId) {
    throw new Error("User ID is required");
  }

  if (!userData) {
    throw new Error("User data is required");
  }

  const response = await offlineFetch(
    `${API_URL}/users/${encodeURIComponent(userId)}`,
    {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        ...getAuditActorHeaders(),
      },
      body: JSON.stringify(userData),
    },
    { queueOnFailure: true, optimisticData: { ...userData, user_id: userId } }
  );

  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message || "Failed to update user"
    );
  }

  if (result.pending_sync) await applyUserCache('update', { ...userData, user_id: userId });
  return result.data;
}
export async function createTerminal(terminalData) {
  const response = await fetch(`${API_URL}/counters`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...getAuditActorHeaders(),
    },
    body: JSON.stringify(terminalData),
  });

  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message || "Failed to create terminal"
    );
  }

  return result.data;
}
export async function updateTerminal(terminalId, terminalData) {
  if (!terminalId) {
    throw new Error("Terminal ID is required");
  }

  const response = await fetch(
    `${API_URL}/counters/${encodeURIComponent(terminalId)}`,
    {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        ...getAuditActorHeaders(),
      },
      body: JSON.stringify(terminalData),
    }
  );

  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message || "Failed to update terminal"
    );
  }

  return result.data;
}
export async function getTerminals() {
  const response = await offlineFetch(`${API_URL}/counters`, {}, { cacheKey: 'api:terminals' });
  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message || "Failed to retrieve terminals"
    );
  }

  return result.data;
}
export async function deleteTerminal(terminalId) {
  if (!terminalId) {
    throw new Error("Terminal ID is required");
  }

  const response = await fetch(
    `${API_URL}/counters/${encodeURIComponent(terminalId)}`,
    {
      method: "DELETE",
      headers: {
        ...getAuditActorHeaders(),
      },
    }
  );

  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message || "Failed to delete terminal"
    );
  }

  return result.data;
}
export async function getStaffByDepartment(departmentId) {
  if (!departmentId) {
    throw new Error("Department ID is required");
  }

  const response = await fetch(
    `${API_URL}/users/department/${encodeURIComponent(departmentId)}`
  );

  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message || "Failed to retrieve department staff"
    );
  }

  return result.data;
}
// =====================================================
// AUTHENTICATION / USER PROFILE API
// =====================================================

export async function getCurrentUserProfile(firebaseUser) {
  if (!firebaseUser) {
    throw new Error("Firebase user is required");
  }

  try {
    const token = await firebaseUser.getIdToken();

    const response = await fetch(`${API_URL}/users/profile`, {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });

    const result = await response.json();
console.log("PROFILE REQUEST URL:", `${API_URL}/users/profile`);
console.log("PROFILE HTTP STATUS:", response.status);
console.log("RAW PROFILE RESPONSE:", result);
console.log("PROFILE DATA:", result.data);

    if (!response.ok || !result.success) {
      throw new Error(
        result.message || "Failed to retrieve user profile"
      );
    }

    return result.data;
  } catch (error) {
    console.error("GET CURRENT USER PROFILE ERROR:", error);
    throw error;
  }
}

// =====================================================
// DASHBOARD ANALYTICS
// =====================================================

export async function getDashboardAnalytics(
  firebaseUser,
  startDate,
  endDate,
  filters = {}
) {
  if (!firebaseUser) {
    throw new Error("Firebase user is required");
  }

  const token = await firebaseUser.getIdToken();
  const params = new URLSearchParams();

  if (startDate) {
    params.set("startDate", startDate);
  }

  if (endDate) {
    params.set("endDate", endDate);
  }

  // Optional: narrow the queue rows to these departments / terminals.
  if (filters.departmentIds?.length) {
    params.set("departmentIds", filters.departmentIds.join(","));
  }

  if (filters.counterIds?.length) {
    params.set("counterIds", filters.counterIds.join(","));
  }

  const queryString = params.toString();

  const response = await fetch(
    `${API_URL}/dashboard/analytics${
      queryString ? `?${queryString}` : ""
    }`,
    {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
    }
  );

  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message || "Failed to load dashboard analytics."
    );
  }

  return result.data;
}

// =====================================================
// REPORTS ANALYTICS
// =====================================================

export async function getReportsAnalytics(
  firebaseUser,
  startDate,
  endDate
) {
  if (!firebaseUser) {
    throw new Error("Firebase user is required");
  }

  const token = await firebaseUser.getIdToken();
  const params = new URLSearchParams();

  if (startDate) {
    params.set("startDate", startDate);
  }

  if (endDate) {
    params.set("endDate", endDate);
  }

  const queryString = params.toString();

  const response = await fetch(
    `${API_URL}/dashboard/analytics${
      queryString ? `?${queryString}` : ""
    }`,
    {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
    }
  );

  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message || "Failed to load reports analytics."
    );
  }

  return result.data;
}

// Per-ticket rows (with terminal) for the Admin Reports page.
// The server scopes them to the signed-in admin's own department.
export async function getAdminReportRows(
  firebaseUser,
  startDate,
  endDate
) {
  if (!firebaseUser) {
    throw new Error("Firebase user is required");
  }

  const token = await firebaseUser.getIdToken();
  const params = new URLSearchParams();

  if (startDate) {
    params.set("startDate", startDate);
  }

  if (endDate) {
    params.set("endDate", endDate);
  }

  const response = await fetch(
    `${API_URL}/staff-queue/report?${params.toString()}`,
    {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
    }
  );

  // A server that doesn't have this route yet answers with an HTML 404
  // page; check before parsing so that surfaces as a normal error.
  const isJson = (response.headers.get("content-type") || "").includes(
    "application/json"
  );

  if (!isJson) {
    throw new Error(
      response.ok
        ? "Unexpected response from the server."
        : `Report request failed (${response.status}).`
    );
  }

  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message || "Failed to load report data."
    );
  }

  return result.data;
}

// =====================================================
// AUDIT LOGS
// =====================================================

// Recent record changes, sign-ins, sign-outs and queue actions for the
// Reports audit modal. SuperAdmin sees every department; Admin is scoped
// to their own on the server, so no department filter is sent from here.
export async function getAuditLogs(firebaseUser, options = {}) {
  if (!firebaseUser) {
    throw new Error("Firebase user is required");
  }

  const token = await firebaseUser.getIdToken();
  const params = new URLSearchParams();

  if (options.startDate) params.set("startDate", options.startDate);
  if (options.endDate) params.set("endDate", options.endDate);
  if (options.search) params.set("search", options.search);
  if (options.action) params.set("action", options.action);
  if (options.entityType) params.set("entityType", options.entityType);
  if (options.limit) params.set("limit", String(options.limit));
  if (options.offset) params.set("offset", String(options.offset));

  const response = await fetch(
    `${API_URL}/audit-logs?${params.toString()}`,
    {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
    }
  );

  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message || "Failed to load audit logs."
    );
  }

  return result.data;
}

export async function recordAuthAudit(firebaseUser, action, method) {
  if (!firebaseUser) return;

  const token = await firebaseUser.getIdToken();

  const response = await fetch(
    `${API_URL}/auth/audit/${encodeURIComponent(action)}`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ method: method || null }),
    }
  );

  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message || "Failed to record session audit."
    );
  }

  return result.data;
}

// =====================================================
// PASSWORD API
// =====================================================

export async function markPasswordChanged(firebaseUser) {
  if (!firebaseUser) {
    throw new Error("Firebase user is required");
  }

  try {
    const token = await firebaseUser.getIdToken();

    const response = await fetch(
      `${API_URL}/auth/password-changed`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
      }
    );

    let result;

    try {
      result = await response.json();
    } catch {
      throw new Error("The server returned an invalid response.");
    }

    if (!response.ok || !result.success) {
      throw new Error(
        result.message || "Failed to update password status."
      );
    }

    return result.data;
  } catch (error) {
    if (error instanceof TypeError) {
      throw new Error(
        "Unable to connect to the backend server."
      );
    }

    throw error;
  }
}

// =====================================================
// LEGACY LOGIN
// =====================================================

export async function loginUser(email, password) {
  if (!email) {
    throw new Error("Email is required");
  }

  if (!password) {
    throw new Error("Password is required");
  }

  const normalizedEmail = email.trim().toLowerCase();

  const response = await fetch(`${API_URL}/auth/login`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      email: normalizedEmail,
      password,
    }),
  });

  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(result.message || "Login failed.");
  }

  return result.data;
}

// =====================================================
// KIOSK PIN API
// =====================================================

export async function verifyKioskPin(kioskId, pin) {
  if (!kioskId) {
    throw new Error("Kiosk ID is required");
  }

  if (!pin) {
    throw new Error("Kiosk PIN is required");
  }

  const response = await fetch(
    `${API_URL}/kiosks/${encodeURIComponent(
      kioskId
    )}/verify-pin`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        pin,
      }),
    }
  );

  const data = await response.json();

  if (!response.ok || !data.success) {
    throw new Error(
      data?.message || "Unable to verify kiosk PIN."
    );
  }

  return data;
}

// =====================================================
// SECURITY PIN API
// =====================================================

export async function getSecurityPinStatus(firebaseUser) {
  if (!firebaseUser) {
    throw new Error("Firebase user is required");
  }

  try {
    const token = await firebaseUser.getIdToken();

    const response = await fetch(
      `${API_URL}/security/pin/status`,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
      }
    );

    const result = await response.json();

    if (!response.ok || !result.success) {
      throw new Error(
        result.message ||
          "Failed to retrieve Security PIN status."
      );
    }

    return result;
  } catch (error) {
    if (error instanceof TypeError) {
      throw new Error(
        "Unable to connect to the backend server."
      );
    }

    throw error;
  }
}

export async function setupSecurityPin(firebaseUser, pin) {
  if (!firebaseUser) {
    throw new Error("Firebase user is required");
  }

  try {
    const token = await firebaseUser.getIdToken();

    const response = await fetch(
      `${API_URL}/security/pin/setup`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          pin,
        }),
      }
    );

    const result = await response.json();

    if (!response.ok || !result.success) {
      throw new Error(
        result.message || "Failed to create the Security PIN."
      );
    }

    return result;
  } catch (error) {
    if (error instanceof TypeError) {
      throw new Error(
        "Unable to connect to the backend server."
      );
    }

    throw error;
  }
}

export async function requestSecurityPinVerification(firebaseUser) {
  if (!firebaseUser) {
    throw new Error("Firebase user is required");
  }

  try {
    const token = await firebaseUser.getIdToken();

    const response = await fetch(
      `${API_URL}/security/pin/request`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
      }
    );

    const result = await response.json();

    if (!response.ok || !result.success) {
      throw new Error(
        result.message || "Failed to send the verification code."
      );
    }

    return result;
  } catch (error) {
    if (error instanceof TypeError) {
      throw new Error(
        "Unable to connect to the backend server."
      );
    }

    throw error;
  }
}

export async function verifySecurityPinCode(
  firebaseUser,
  code,
  pin
) {
  if (!firebaseUser) {
    throw new Error("Firebase user is required");
  }

  try {
    const token = await firebaseUser.getIdToken();

    const response = await fetch(
      `${API_URL}/security/pin/verify`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          code,
          pin,
        }),
      }
    );

    const result = await response.json();

    if (!response.ok || !result.success) {
      const error = new Error(
        result.message ||
          "Failed to verify the Security PIN."
      );

      error.attemptsRemaining =
        result.attemptsRemaining;

      throw error;
    }

    return result;
  } catch (error) {
    if (error instanceof TypeError) {
      throw new Error(
        "Unable to connect to the backend server."
      );
    }

    throw error;
  }
}

export async function validateSecurityPin(firebaseUser, pin) {
  if (!firebaseUser) {
    throw new Error("Firebase user is required");
  }

  try {
    const token = await firebaseUser.getIdToken();

    const response = await fetch(
      `${API_URL}/security/pin/validate`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          pin,
        }),
      }
    );

    const result = await response.json();

    if (!response.ok || !result.success) {
      throw new Error(
        result.message || "Invalid Security PIN."
      );
    }

    return result;
  } catch (error) {
    if (error instanceof TypeError) {
      throw new Error(
        "Unable to connect to the backend server."
      );
    }

    throw error;
  }
}

export async function validateKioskSecurityPin(kioskId, pin) {
  if (!kioskId) {
    throw new Error("Kiosk ID is required.");
  }

  if (!pin) {
    throw new Error("Security PIN is required.");
  }

  const response = await fetch(
    `${API_URL}/security/pin/kiosk-validate`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        kiosk_id: kioskId,
        pin,
      }),
    }
  );

  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message || "Invalid Security PIN."
    );
  }

  return result;
}
export async function getKioskUnlockStatus(kioskId) {
  if (!kioskId) {
    throw new Error("Kiosk ID is required.");
  }

  const response = await offlineFetch(
    `${API_URL}/security/pin/kiosk-status/${encodeURIComponent(kioskId)}`,
    {},
    { cacheKey: `api:kiosk-unlock:${kioskId}` }
  );

  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message || "Failed to retrieve kiosk unlock status."
    );
  }

  return result;
}
// =====================================================
// BACKEND / DATABASE TEST
// =====================================================

export async function testBackend() {
  const response = await fetch(`${API_URL}/test`);

  if (!response.ok) {
    throw new Error("Backend request failed");
  }

  return response.json();
}

export async function getDatabaseStatus() {
  const response = await fetch(`${API_URL}/database/status`);

  if (!response.ok) {
    throw new Error("Failed to retrieve database status");
  }

  return response.json();
}

// =====================================================
// POSITION API
// =====================================================

export async function getPositions() {
  const response = await offlineFetch(`${API_URL}/positions`, {}, { cacheKey: 'api:positions' });

  if (!response.ok) {
    throw new Error(
      "Unable to connect to the backend server."
    );
  }

  const result = await response.json();

  if (!result.success) {
    throw new Error(
      result.message || "Failed to retrieve positions"
    );
  }

  return result.data;
}

export async function createPosition(position) {
  if (!position) {
    throw new Error("Position data is required");
  }

  const response = await fetch(`${API_URL}/positions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...getAuditActorHeaders(),
    },
    body: JSON.stringify(position),
  });

  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message || "Failed to create position"
    );
  }

  return result.data;
}

export async function updatePosition(positionId, position) {
  if (!positionId) {
    throw new Error("Position ID is required");
  }

  if (!position) {
    throw new Error("Position data is required");
  }

  const response = await fetch(
    `${API_URL}/positions/${encodeURIComponent(positionId)}`,
    {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        ...getAuditActorHeaders(),
      },
      body: JSON.stringify(position),
    }
  );

  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message || "Failed to update position"
    );
  }

  return result.data;
}

export async function deletePosition(positionId) {
  if (!positionId) {
    throw new Error("Position ID is required");
  }

  const response = await fetch(
    `${API_URL}/positions/${encodeURIComponent(positionId)}`,
    {
      method: "DELETE",
      headers: {
        ...getAuditActorHeaders(),
      },
    }
  );

  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message || "Failed to delete position"
    );
  }

  return result.data;
}

// =====================================================
// REPORTS
// =====================================================

export async function getReportDepartments(firebaseUser) {
  if (!firebaseUser) {
    throw new Error("Firebase user is required");
  }

  const token = await firebaseUser.getIdToken();

  const response = await fetch(
    `${API_URL}/reports/departments`,
    {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
    }
  );

  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message ||
        "Failed to load report departments."
    );
  }

  return result.data;
}

export async function getReportKiosks(firebaseUser) {
  if (!firebaseUser) {
    throw new Error("Firebase user is required");
  }

  const token = await firebaseUser.getIdToken();

  const response = await fetch(
    `${API_URL}/reports/kiosks`,
    {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
    }
  );

  const result = await response.json();

  if (!response.ok || !result.success) {
    throw new Error(
      result.message ||
        "Failed to load report kiosks."
    );
  }

  return result.data;
}

export async function getReportData(
  firebaseUser,
  {
    reportType,
    startDate,
    endDate,
    departmentId = 'all',
    kioskId = 'all',
  }
) {
  if (!firebaseUser) {
    throw new Error(
      'Firebase user is required.'
    );
  }

  const token =
    await firebaseUser.getIdToken();

  const params =
    new URLSearchParams();

  params.set(
    'reportType',
    reportType
  );

  params.set(
    'startDate',
    startDate
  );

  params.set(
    'endDate',
    endDate
  );

  if (departmentId !== 'all') {
    params.set(
      'departmentId',
      departmentId
    );
  }

  if (kioskId !== 'all') {
    params.set(
      'kioskId',
      kioskId
    );
  }

  const response = await fetch(
    `${API_URL}/reports/data?${params.toString()}`,
    {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type':
          'application/json',
      },
    }
  );

  const result =
    await response.json();

  if (
    !response.ok ||
    !result.success
  ) {
    throw new Error(
      result.message ||
        'Failed to load report.'
    );
  }

  return result.data;
}
